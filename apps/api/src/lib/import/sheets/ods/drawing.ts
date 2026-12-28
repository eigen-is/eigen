// The charts and pictures of an ods sheet: the frames that hold one, over the grid or in a cell, each read into a chart or
// an image record of its sheet. A chart's ranges may name any sheet, so the frames are placed once every sheet has its
// id. A picture's alt text and link are not read, as Eigen's sheet picture has neither.

import { ptToPx, pxToPt } from '@workspace/lib/docs/eigendoc';
import type { ChartRecord, ImageRecord, SheetContent } from '@workspace/lib/sheets/ops';
import { generateKeyBetween, normalizeAngle, round4 } from '@workspace/lib/vector';
import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import type { Placed } from '../../../odf/drawing';
import { graphic, placedBox, readFill, readPictureLook, readStroke } from '../../../odf/drawing';
import { odfAttr, odfChild, odfChildren, odfElements, odfName, odfText, odfWork } from '../../../odf/odf';
import type { ChartSource } from '../../../odf/odf-chart';
import { readOdfChart } from '../../../odf/odf-chart';
import type { OdfPackage } from '../../../odf/package';
import type { OdfStyles } from '../../../odf/styles';
import type { odfPictures } from '../../odf-media';
import type { OutputBudget } from '../book';
import { floatingBox, linesLength } from '../floating';
import type { GridFrame } from '../grid';

// A frame that holds an object or a picture, and the cell its place counts from: its own, or the first for one over the
// grid.
export type ObjectFrame = { frame: XmlElement; row: number; column: number };

export type SheetObjects = { sheet: SheetContent; fields: GridFrame['fields']; frames: readonly ObjectFrame[] };

type DrawingContext = {
    styles: Pick<OdfStyles, 'chain'>;
    object: OdfPackage['object'];
    picture: ReturnType<typeof odfPictures>;
    data: ChartSource;
    // Throws past the output budget, which a chart's parts' text and each picture count toward: enough of them refuse the
    // workbook.
    charge: OutputBudget['charge'];
    lost: Lost;
};

const PT_PER_PX = pxToPt(1);

// Hands on the frames inside a cell or over a sheet, at any depth, that hold an object, which may be a chart, or a
// picture. Any other object is counted, as is a shape, and a picture in a group, which the xlsx reader doesn't read
// either.
export function readFrames(
    element: XmlElement,
    context: { styles: OdfStyles; lost: Lost },
    onObject: (frame: XmlElement) => void,
): void {
    const { styles, lost } = context;
    for (const child of odfElements(element)) {
        const name = odfName(child) ?? '';
        // An object carries a picture of itself for programs that can't show it.
        if (name === 'draw:frame' && odfChild(child, 'draw:object')) onObject(child);
        else if (name === 'draw:frame' && odfChild(child, 'draw:object-ole')) lost('objects-dropped');
        else if (name === 'draw:frame' && odfChild(child, 'draw:image')) {
            if (odfName(element) === 'draw:g') lost('images-dropped');
            else onObject(child);
        } else {
            const isShape =
                SHAPES.has(name) || (name === 'draw:frame' && odfChild(child, 'draw:text-box') !== undefined);
            if (name === 'draw:control' || (isShape && isSeen(child, styles))) lost('shapes-dropped');
            readFrames(child, context, onObject);
        }
    }
}

const SHAPES: ReadonlySet<string> = new Set([
    'draw:caption',
    'draw:circle',
    'draw:connector',
    'draw:custom-shape',
    'draw:ellipse',
    'draw:line',
    'draw:measure',
    'draw:path',
    'draw:polygon',
    'draw:polyline',
    'draw:rect',
    'draw:regular-polygon',
]);

// Whether a shape or a text box shows a text, a fill or a line. A shape that states no paint has both.
function isSeen(shape: XmlElement, styles: OdfStyles): boolean {
    if (holdsText(shape)) return true;
    const chain = styles.chain('graphic', odfAttr(shape, 'draw:style-name'));
    const paint = odfName(shape) === 'draw:frame' ? 'none' : 'solid';
    const fill = readFill((...names) => graphic(chain, ...names), styles);
    return (fill.kind ?? paint) !== 'none' || readStroke(chain, styles, paint) !== undefined;
}

function holdsText(element: XmlElement): boolean {
    return odfText(element).trim() !== '' || odfElements(element).some(holdsText);
}

// One the reader can't place or draw is left out and counted, as is an object that is no chart.
export function placeDrawings(sheets: readonly SheetObjects[], context: DrawingContext): void {
    let charts = 0;
    for (const { sheet, fields, frames } of sheets) {
        let index: string | null = null;
        const paint = () => {
            index = generateKeyBetween(index, null);
            return index;
        };
        for (const { frame, row, column } of frames.toSorted((a, b) => depthOf(a.frame) - depthOf(b.frame))) {
            const link = odfChild(frame, 'draw:object');
            const object = link && context.object(odfAttr(link, 'xlink:href'));
            if (link && object?.kind !== 'chart') {
                context.lost('objects-dropped');
                continue;
            }
            // The lines before each frame are gone through to place it.
            odfWork.charge(sheet.rows.length + sheet.columns.length);
            const placed = placedBox(frame);
            const isSized = placed && placed.box.width > 0 && placed.box.height > 0;
            const box =
                isSized &&
                floatingBox({
                    x: linesLength(sheet.columns, fields.defaultColWidth, column) + ptToPx(placed.box.x),
                    y: linesLength(sheet.rows, fields.defaultRowHeight, row) + ptToPx(placed.box.y),
                    width: ptToPx(placed.box.width),
                    height: ptToPx(placed.box.height),
                });
            if (!object) {
                const image = box && imageOf(frame, placed, box, context);
                if (image) (sheet.records.image ??= {})[crypto.randomUUID()] = { ...image, index: paint() };
                else context.lost('images-dropped');
                continue;
            }
            const chart = box ? readOdfChart(object, context.data, PT_PER_PX) : undefined;
            if (!box || !chart || 'unsupported' in chart) {
                context.lost('charts-dropped');
                continue;
            }
            context.charge(
                0,
                Object.values(chart.parts).reduce((sum, text) => sum + text.length, 0),
            );
            if (chart.simplified) context.lost('charts-simplified');
            const record: ChartRecord = { index: paint(), ...box, ...chart.look, ...chart.parts };
            (sheet.records.chart ??= {})[`${sheet.id}/chart-${charts++}`] = record;
        }
    }
}

// None for one whose file doesn't come in.
function imageOf(
    frame: XmlElement,
    placed: Placed,
    { x, y, width, height }: ReturnType<typeof floatingBox>,
    { styles, picture, charge, lost }: DrawingContext,
): Omit<ImageRecord, 'index'> | undefined {
    const file = picture(odfChildren(frame, 'draw:image'));
    if (!file) return undefined;
    charge(1, file.name.length);
    const chain = styles.chain('graphic', odfAttr(frame, 'draw:style-name'));
    const look = readPictureLook(chain, placed, file.natural);
    if (look.crop === null) lost('crops-dropped');
    // The file states its turn in radians, whose rounding is no part of the angle.
    const angle = normalizeAngle(round4(look.angle));
    return {
        x,
        y,
        width,
        height,
        ...(angle !== 0 && { angle }),
        mediaName: file.name,
        ...(look.crop && { crop: look.crop }),
        ...(look.flipH && { flipH: 1 }),
    };
}

// The higher is drawn over the lower. One without a place in the stack is at its foot.
function depthOf(frame: XmlElement): number {
    return Number(odfAttr(frame, 'draw:z-index')) || 0;
}
