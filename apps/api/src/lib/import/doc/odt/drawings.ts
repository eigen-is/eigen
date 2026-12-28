// The odt reader's drawings: a picture becomes a figure, a chart a chart, a formula an equation and a frame or a shape
// with text a text box, each in the line, beside the text, or in front of or behind it, where the file puts it. A
// picture outside the file is never fetched. What else a frame holds, such as a sheet, is left out and counted.

import type { JSONContent } from '@tiptap/core';
import { CHART_DEFAULT_SIZE, CHART_MAX_SIDE } from '@workspace/lib/charts';
import type { FigureAttrs, FigureFrameAttrs } from '@workspace/lib/docs/eigendoc';
import { pagePx, ptToPx, pxToPt, readFigureAttrs } from '@workspace/lib/docs/eigendoc';
import { parseCrop, serializeCrop } from '@workspace/lib/vector';
import { MathError, readMathml, writeMathml } from '@workspace/math';
import { CHART_NOT_IMPORTED, droppedChart } from '../../../charts/file-chart';
import type { XmlElement } from '../../../core/xml';
import { graphic, mirroredCrop, placedBox, readPictureLook } from '../../../odf/drawing';
import {
    odfAttr,
    odfChild,
    odfChildren,
    odfContent,
    odfElements,
    odfName,
    odfText,
    odfWork,
    readCount,
    readLength,
} from '../../../odf/odf';
import { readOdfChart } from '../../../odf/odf-chart';
import type { OdfObject } from '../../../odf/package';
import { packagePath } from '../../../odf/package';
import type { StyleChain } from '../../../odf/styles';
import { PICTURE_NOT_IMPORTED } from '../../media';
import { alignedIn, floatSide, isInFlowFigure, pictureSize, UNSIZED } from '../figures';
import type { Block } from './assemble';
import { captionOf } from './assemble';
import type { Reader, Scope } from './package';
import { readBoxed } from './text-boxes';

const EMBEDDED = new Set(['draw:object', 'draw:object-ole', 'draw:floating-frame', 'draw:plugin', 'draw:applet']);

// Where the drawing goes, the most px it may take there, and whether it is no part of a group.
export type Spot = { layout: FigureFrameAttrs; room: number; alone: boolean };

// Puts the figures and text boxes of a draw element on `into`, in order, and what stands after its paragraph on `after`.
// A header or footer holds a picture in its line alone: beside or over the text it would cover the page's body. One
// behind the text, such as a letterhead or a watermark, is left out, as in the line it would push the body off the page.
export function readDrawing(
    reader: Reader,
    drawing: XmlElement,
    into: JSONContent[],
    after: Block[],
    scope: Scope,
): void {
    if (odfName(drawing) === 'draw:a') {
        for (const child of odfElements(drawing)) readDrawing(reader, child, into, after, scope);
        return;
    }
    const chain = chainOf(reader, drawing);
    const anchor = odfAttr(drawing, 'text:anchor-type') ?? graphic(chain, 'text:anchor-type');
    const floats = anchor !== undefined && anchor !== 'as-char';
    const inBand = scope.story === 'band';
    if (floats && inBand && graphic(chain, 'style:run-through') === 'background') {
        reader.lost('band-content-dropped');
        return;
    }
    const parts = partsOf(drawing);
    const alone = parts.length === 1;
    // One frame has one place, where a group's pictures would stack. The page a drawing hangs from is known for the first.
    const over =
        floats &&
        graphic(chain, 'style:wrap') === 'run-through' &&
        alone &&
        scope.story === 'body' &&
        scope.tables === 0 &&
        !scope.box &&
        (anchor !== 'page' || readCount(odfAttr(drawing, 'text:anchor-page-number'), 2) === 1);
    const room = over ? Math.floor(pagePx(reader.page).width) : reader.columnPx;
    const layout = floats ? placementOf(reader, parts, chain, { over, room, paged: anchor === 'page' }, scope) : {};
    const figures: JSONContent[] = [];
    const following: Block[] = [];
    for (const part of parts) readPart(reader, part, { layout, room, alone }, figures, following, scope);
    if (floats && inBand && !scope.box) for (const _figure of figures) reader.lost('band-images-unanchored');
    // A picture grouped with its caption.
    const [figure, second] = figures;
    const caption = figure && !second && isInFlowFigure(figure) ? captionOf(following) : undefined;
    if (caption && !readFigureAttrs(figure?.attrs ?? {}).caption)
        into.push({ ...figure, attrs: { ...figure?.attrs, caption } });
    else {
        for (const each of figures) into.push(each);
        for (const block of following) after.push(block);
    }
}

const chainOf = ({ styles }: Reader, drawing: XmlElement) =>
    styles.chain('graphic', odfAttr(drawing, 'draw:style-name'));

// The drawings a group shows, in document order, or the one that is no group.
function partsOf(drawing: XmlElement, into: XmlElement[] = []): XmlElement[] {
    const name = odfName(drawing);
    if (name === 'draw:g' || name === 'draw:a') for (const child of odfElements(drawing)) partsOf(child, into);
    // A group's own title is no drawing.
    else if (name?.startsWith('draw:')) into.push(drawing);
    return into;
}

const BESIDE = new Set(['left', 'right', 'parallel', 'dynamic', 'biggest']);
const ALIGNED = new Set(['left', 'center', 'right', 'inside', 'outside']);

// Where the file puts what floats, as the doc holds it: `over` the text at its offsets, beside it on the side the text
// leaves free, or else a block.
function placementOf(
    reader: Reader,
    parts: XmlElement[],
    chain: StyleChain,
    { over, room, paged }: { over: boolean; room: number; paged: boolean },
    scope: Scope,
): FigureFrameAttrs {
    const { width: paper, margin } = pagePx(reader.page);
    const span = spanOf(parts);
    const width = Math.min(room, span.width);
    const position = graphic(chain, 'style:horizontal-pos') ?? '';
    const named = ALIGNED.has(position) ? position : undefined;
    const area = areaOf(reader, graphic(chain, 'style:horizontal-rel') ?? (paged ? 'page' : undefined));
    const start = area.start + (named ? alignedIn(named, area.width, width || undefined) : span.x);
    const x = Math.min(Math.max(start, -margin.left), paper - margin.left - width);
    if (over) {
        const layout = graphic(chain, 'style:run-through') === 'background' ? 'behind' : 'front';
        return { layout, offsetX: x, offsetY: lineOffset(chain, span.y, paged ? margin.top : undefined, scope) };
    }
    const side = floatSide(named, x + width / 2, reader.columnPx);
    const wrap = graphic(chain, 'style:wrap') ?? '';
    if (BESIDE.has(wrap) && scope.story === 'body') {
        const free = wrap === 'right' ? 'left' : wrap === 'left' ? 'right' : side;
        return { layout: `wrap-${free}` };
    }
    return { alignment: named === 'center' ? named : side };
}

// The box around the drawings, in px from where the file counts. A side none of them states is 0.
function spanOf(parts: XmlElement[]): { x: number; y: number; width: number } {
    let [left, top, right] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const part of parts) {
        const { x, y, width } = placedBox(part, UNKNOWN)?.box ?? { x: 0, y: 0, width: 0 };
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x + width);
    }
    return parts.length === 0
        ? { x: 0, y: 0, width: 0 }
        : { x: ptToPx(left), y: ptToPx(top), width: ptToPx(right - left) };
}

const UNKNOWN = { width: 0, height: 0 };

// The area a drawing is placed in, in px from the text column's left edge. The place of a character in its line is
// unknown, so one counts as the column.
function areaOf(reader: Reader, relative: string | undefined): { start: number; width: number } {
    const { width, margin } = pagePx(reader.page);
    if (relative === 'page') return { start: -margin.left, width };
    if (relative === 'page-start-margin') return { start: -margin.left, width: margin.left };
    if (relative === 'page-end-margin') return { start: reader.columnPx, width: margin.right };
    return { start: 0, width: reader.columnPx };
}

const FROM_LINE = new Set(['paragraph-content', 'line', 'char', 'text', 'baseline']);

// The vertical offset from the paragraph's first line, in px, or none for one counted from another area. One from the
// paragraph counts from the top of the space before it, and one on the first page, `pageTop` px above the text, from
// the page.
function lineOffset(chain: StyleChain, y: number, pageTop: number | undefined, scope: Scope): number | null {
    const position = graphic(chain, 'style:vertical-pos') ?? 'from-top';
    if (position !== 'from-top' && position !== 'top') return null;
    const offset = position === 'top' ? 0 : y;
    const relative = graphic(chain, 'style:vertical-rel') ?? (pageTop === undefined ? 'paragraph' : 'page');
    if (pageTop !== undefined)
        return relative === 'page' ? offset - pageTop : relative === 'page-content' ? offset : null;
    if (relative === 'paragraph') return offset - (scope.spaceBefore ?? 0);
    return FROM_LINE.has(relative) ? offset : null;
}

function readPart(
    reader: Reader,
    drawing: XmlElement,
    spot: Spot,
    into: JSONContent[],
    after: Block[],
    scope: Scope,
): void {
    const embedded = odfElements(drawing).find((child) => EMBEDDED.has(odfName(child) ?? ''));
    if (embedded) {
        const object = reader.pkg.object(odfAttr(embedded, 'xlink:href'));
        if (object?.kind === 'formula') {
            readEquationFrame(reader, object, into);
            return;
        }
        const isChart = object?.kind === 'chart';
        // The editor puts no chart in a note.
        if (isChart && scope.story !== 'note') readChartFrame(reader, drawing, object, spot, into, after);
        else reader.lost(isChart ? 'charts-dropped' : 'objects-dropped');
        return;
    }
    const images = odfChildren(drawing, 'draw:image');
    if (images.length > 0) {
        readPicture(reader, drawing, images, spot, into, after);
        return;
    }
    const { figure, following = [] } = readBoxed(reader, drawing, chainOf(reader, drawing), spot, scope);
    if (figure) into.push(figure);
    for (const block of following) after.push(block);
}

// One the reader can't draw leaves a line that names its kind and its title.
function readChartFrame(
    reader: Reader,
    frame: XmlElement,
    object: OdfObject,
    { layout, room }: Spot,
    into: JSONContent[],
    after: Block[],
): void {
    const width = sideOf(frame, 'svg:width');
    const height = sideOf(frame, 'svg:height');
    const drawn = width && height ? { width, height } : CHART_DEFAULT_SIZE;
    const scale = Math.min(1, room / drawn.width, CHART_MAX_SIDE / drawn.height);
    const size = {
        width: Math.max(1, Math.round(drawn.width * scale)),
        height: Math.max(1, Math.round(drawn.height * scale)),
    };
    const chart = readOdfChart(object, 'table', pxToPt(drawn.width) / size.width);
    if (chart && 'parts' in chart) {
        if (chart.simplified) reader.lost('charts-simplified');
        into.push({ type: 'chart', attrs: { ...chart.parts, ...chart.look, ...size, ...layout } });
        return;
    }
    reader.lost('charts-dropped');
    leaveLine(chart ? droppedChart(chart.unsupported) : [CHART_NOT_IMPORTED], after);
}

// An equation stands in its line wherever the file puts it, and one past a bound of the package is its text. How large
// it draws is the text's to say.
function readEquationFrame(reader: Reader, object: OdfObject, into: JSONContent[]): void {
    const math = object.content();
    // Read first, as it charges what the package walks: many frames may show one object.
    const text = math && mathmlText(math).trim().replace(/\s+/g, ' ');
    if (math?.local !== 'math') {
        reader.lost('objects-dropped');
        return;
    }
    try {
        into.push({
            type: 'equation',
            attrs: { mathml: writeMathml(readMathml(math)), display: math.attributes['display'] === 'block' },
        });
    } catch (error) {
        if (!(error instanceof MathError)) throw error;
        if (text) into.push({ type: 'text', text, marks: [] });
        else reader.lost('objects-dropped');
    }
}

// What the package takes to read an element, beside the look at it that odfContent charges.
const MATHML_WORK = 30;

// All but the notes a program keeps for itself.
function mathmlText(element: XmlElement): string {
    odfWork.charge(MATHML_WORK);
    for (const value of Object.values(element.attributes)) odfWork.charge(value.length);
    const text = odfContent(element).map((child) => (typeof child === 'string' ? child : mathmlText(child)));
    return element.local.startsWith('annotation') ? '' : text.join('');
}

// One left out leaves a line that says so, and its alt text where the picture lives outside the file.
function readPicture(
    reader: Reader,
    frame: XmlElement,
    images: XmlElement[],
    { layout, room }: Spot,
    into: JSONContent[],
    after: Block[],
): void {
    const textOf = (element: XmlElement | undefined) => element && odfText(element).trim();
    const alt = textOf(odfChild(frame, 'svg:desc')) || textOf(odfChild(frame, 'svg:title')) || null;
    const picture = reader.picture(images);
    if (picture) {
        const width = sideOf(frame, 'svg:width');
        const size = width ? pictureSize(width, sideOf(frame, 'svg:height'), room) : UNSIZED;
        const look = cropAndFlips(reader, frame, picture.natural, size);
        into.push({ type: 'figure', attrs: { mediaName: picture.name, alt, ...size, ...look, ...layout } });
        return;
    }
    reader.lost('images-dropped');
    const outside = images.some((image) => {
        const href = odfAttr(image, 'xlink:href');
        return href && !packagePath(href);
    });
    leaveLine(outside && alt ? [PICTURE_NOT_IMPORTED, alt] : [PICTURE_NOT_IMPORTED], after);
}

const UNTURNED = { box: { x: 0, y: 0, width: 0, height: 0, angle: 0 }, mirrored: false };

// Half a turn is both flips, and a doc has no other turn. A crop needs both sides of its frame, so one on a picture
// without them is counted as dropped, as one Eigen can't store is.
function cropAndFlips(
    reader: Reader,
    frame: XmlElement,
    natural: { width: number; height: number } | undefined,
    { width, height }: Pick<FigureAttrs, 'width' | 'height'>,
): Pick<FigureAttrs, 'crop' | 'flipH' | 'flipV'> {
    const chain = chainOf(reader, frame);
    const look = readPictureLook(chain, placedBox(frame, UNKNOWN) ?? UNTURNED, natural);
    const halfTurn = Math.round(look.angle) === 180;
    const flips = { flipH: look.flipH !== halfTurn || null, flipV: halfTurn || null };
    if (look.crop === '') return flips;
    const crop = width && height ? parseCrop(look.crop) : null;
    if (!crop) {
        reader.lost('crops-dropped');
        return flips;
    }
    // Only a mirror goes before the cut, not a turn.
    const mirror = graphic(chain, 'style:mirror') ?? '';
    const flipped = { flipH: mirror.includes('horizontal'), flipV: mirror.includes('vertical') };
    return { ...flips, crop: serializeCrop(mirroredCrop(crop, flipped)) };
}

// What a drawing left out says in its place.
function leaveLine(lines: string[], after: Block[]): void {
    const content = lines.flatMap((text, index): JSONContent[] => [
        ...(index > 0 ? [{ type: 'hardBreak' }] : []),
        { type: 'text', text },
    ]);
    after.push({ kind: 'block', node: { type: 'paragraph', content }, quote: 0 });
}

// In px. A side that is no length above zero is unknown.
function sideOf(frame: XmlElement, name: 'svg:width' | 'svg:height'): number | null {
    const points = readLength(odfAttr(frame, name));
    return points !== undefined && points > 0 ? ptToPx(points) : null;
}
