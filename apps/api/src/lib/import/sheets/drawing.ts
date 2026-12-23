// A worksheet's or a chart sheet's drawing: the anchors that place its charts and pictures over the grid, each read
// into a chart or an image record of its sheet. Shapes are not read. A chart's refs may name any sheet, so the
// drawings are placed once every sheet has its id.

import { exceedsChartSpecBytes, newChartSpecParts } from '@workspace/lib/charts';
import {
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
    SHEET_DEFAULT_COL_WIDTH,
    SHEET_DEFAULT_ROW_HEIGHT,
    sheetFloatingBox,
} from '@workspace/lib/sheets';
import type { ChartRecord, ImageRecord, SheetContent } from '@workspace/lib/sheets/ops';
import { generateKeyBetween, normalizeAngle } from '@workspace/lib/vector';
import type { XmlElement } from '../../core/xml';
import { hasXmlName, xmlAttr, xmlChild, xmlTrimmedText } from '../../core/xml';
import type { Lost } from '../../document/transform/protocol';
import type { Box, DrawingTheme } from '../../ooxml/drawingml';
import { anchoredBox, blipEmbeds, DEGREE, readCrop } from '../../ooxml/drawingml';
import {
    A_NS,
    alternativeFor,
    C_NS,
    EMU_PER_PX,
    emu,
    isOn,
    ooxmlChild,
    ooxmlElements,
    R_NS,
    SML_NS,
    XDR_NS,
} from '../../ooxml/ooxml';
import type { ChartPartRead } from '../../ooxml/ooxml-chart';
import { chartCost, chartPart, readChart, readChartPartLook } from '../../ooxml/ooxml-chart';
import type { OoxmlPackage, Relationship } from '../../ooxml/opc';
import { optional, relTarget } from '../../ooxml/opc';
import type { MediaPart } from '../image-types';
import { pictureMediaPart } from '../image-types';

export type Drawing = {
    // The sheet whose records the drawing's charts and pictures join, its lines and default sizes read.
    sheet: SheetContent;
    // A chart sheet holds its one chart at its top left.
    chartSheet: boolean;
    anchors: XmlElement[];
    rels: ReadonlyMap<string, Relationship>;
};

// Excel's chart sheet at its default page, for one whose anchor names no size.
export const CHART_SHEET_SIZE = { width: 977, height: 638 };

// Requires names prefixes, not namespaces: the drawing vocabulary this reader reads. A chartex choice (waterfall,
// funnel, …) falls back to its shape.
const drawingAlternative = alternativeFor(new Set(['xdr', 'a', 'r', 'c']));

const ANCHORS = new Set(['twoCellAnchor', 'oneCellAnchor', 'absoluteAnchor']);

// The anchors of the drawing a sheet's part names; none when the part is missing, damaged or no drawing.
export function readSheetDrawing(
    pkg: OoxmlPackage,
    rest: XmlElement | undefined,
    rels: ReadonlyMap<string, Relationship>,
): Pick<Drawing, 'anchors' | 'rels'> | undefined {
    const reference = rest && xmlChild(rest, SML_NS, 'drawing');
    const path = relTarget(rels, reference && xmlAttr(reference, R_NS, 'id'), 'drawing');
    const root = path === undefined ? undefined : optional(() => pkg.part(path));
    if (!path || !root || !hasXmlName(root, XDR_NS, 'wsDr')) return undefined;
    return {
        anchors: ooxmlElements(root, drawingAlternative).filter(
            (element) => element.ns === XDR_NS && ANCHORS.has(element.local),
        ),
        rels: optional(() => pkg.relationships(path)) ?? new Map(),
    };
}

type DrawingContext = {
    pkg: OoxmlPackage;
    theme: DrawingTheme;
    // A sheet's id by the name the workbook writes.
    sheetId(name: string): string | undefined;
    // A chart's elements, a picture's fill or an anchor's tracks, charged only when the budget left covers them, else it
    // is left out.
    spend(count: number): boolean;
    // Throws past the output budget, which a chart's parts' text counts toward: enough charts refuse the workbook.
    charge(cells: number, text: number): void;
    // A picture part's media file; none past the import's picture caps or for bytes that don't read.
    mediaName(part: MediaPart): string | undefined;
    lost: Lost;
};

// Each drawing's charts and pictures onto its sheet, in file order. One the reader can't place or draw is left out
// and counted, and a chart part is read once however many anchors name it.
export function placeDrawings(drawings: readonly Drawing[], context: DrawingContext): void {
    const costs = new Map<XmlElement, number>();
    const charts = new Map<XmlElement, ChartPartRead | undefined>();
    let placed = 0;
    for (const { sheet, chartSheet, anchors, rels } of drawings) {
        for (const rel of rels.values()) if (rel.type.endsWith('/chartEx')) context.lost('charts-dropped');
        let index: string | null = null;
        const paint = () => {
            index = generateKeyBetween(index, null);
            return index;
        };
        for (const anchor of anchors) {
            const from = markerOf(xmlChild(anchor, XDR_NS, 'from'));
            const to = markerOf(xmlChild(anchor, XDR_NS, 'to'));
            const tracks = chartSheet ? 0 : [from, to].reduce((sum, at) => sum + (at ? at.col + at.row : 0), 0);
            const picture = chartSheet
                ? undefined
                : ooxmlElements(anchor, drawingAlternative).find((element) => hasXmlName(element, XDR_NS, 'pic'));
            if (picture) {
                const image = pictureOf(picture, rels, context, () => anchorBox(anchor, from, to, sheet), tracks);
                if (image) (sheet.records.image ??= {})[crypto.randomUUID()] = { ...image, index: paint() };
                else context.lost('images-dropped');
                continue;
            }
            // The c:chart the anchor's graphic frame shows.
            const frame = ooxmlElements(anchor, drawingAlternative).find((element) =>
                hasXmlName(element, XDR_NS, 'graphicFrame'),
            );
            const graphic = frame && xmlChild(frame, A_NS, 'graphic');
            const data = graphic && xmlChild(graphic, A_NS, 'graphicData');
            const reference = data && xmlChild(data, C_NS, 'chart');
            if (!reference) continue;
            const root = chartPart(context.pkg, rels, xmlAttr(reference, R_NS, 'id'), 'xl/charts/');
            if (root && !costs.has(root)) costs.set(root, chartCost(root));
            const cost = root && costs.get(root);
            const chart = root && cost !== undefined && context.spend(cost + tracks) ? chartOf(root) : undefined;
            const box =
                chart &&
                (chartSheet
                    ? floatingBox({ x: 0, y: 0, ...(sizeOf(anchor) ?? CHART_SHEET_SIZE) })
                    : anchorBox(anchor, from, to, sheet));
            if (!root || !chart || !box) {
                context.lost('charts-dropped');
                continue;
            }
            context.charge(
                0,
                Object.values(chart.parts).reduce((sum, text) => sum + text.length, 0),
            );
            if (chart.simplified) context.lost('charts-simplified');
            const look = readChartPartLook(root, { theme: context.theme, emuPerPx: EMU_PER_PX, host: 'xlsx' });
            const record: ChartRecord = { index: paint(), ...box, ...look, ...chart.parts };
            (sheet.records.chart ??= {})[`${sheet.id}/chart-${placed++}`] = record;
            if (chartSheet) break;
        }
    }

    // By the cells it names, else by its caches; none when the reader can't draw it or it is too large to store.
    function chartOf(root: XmlElement): ChartPartRead | undefined {
        if (charts.has(root)) return charts.get(root);
        const read = readChart(root, {
            theme: context.theme,
            data: { ranges: context.sheetId },
            emuPerPx: EMU_PER_PX,
        });
        const known = 'spec' in read && { parts: newChartSpecParts(read.spec), simplified: read.simplified };
        const chart = known && !exceedsChartSpecBytes(known.parts) ? known : undefined;
        charts.set(root, chart);
        return chart;
    }
}

// Excel and LibreOffice anchor a picture turned sideways over its box turned a quarter, so its own box is that one
// turned back. Its part is its svgBlip's, else its blip's.
function pictureOf(
    picture: XmlElement,
    rels: ReadonlyMap<string, Relationship>,
    context: DrawingContext,
    place: () => Box | undefined,
    tracks: number,
): Omit<ImageRecord, 'index'> | undefined {
    const fill = ooxmlChild(picture, XDR_NS, 'blipFill', drawingAlternative);
    const [svg, raster] = blipEmbeds(fill && xmlChild(fill, A_NS, 'blip'));
    const part = pictureMediaPart(context.pkg, rels, svg, 'xl/') ?? pictureMediaPart(context.pkg, rels, raster, 'xl/');
    // Every sheet that names one drawing scans its fills for a crop again.
    if (!part || !context.spend(tracks + 1 + (fill?.children.length ?? 0))) return undefined;
    const anchored = place();
    const mediaName = anchored && context.mediaName(part);
    if (!anchored || !mediaName) return undefined;
    const properties = xmlChild(picture, XDR_NS, 'spPr');
    const xfrm = properties && xmlChild(properties, A_NS, 'xfrm');
    const attribute = (name: string) => xfrm && xmlAttr(xfrm, '', name);
    const angle = normalizeAngle(Number(attribute('rot')) / DEGREE || 0);
    const { x, y, width, height } = floatingBox(anchoredBox(anchored, angle));
    const crop = readCrop(fill && xmlChild(fill, A_NS, 'srcRect'));
    if (crop === null) context.lost('crops-dropped');
    return {
        x,
        y,
        width,
        height,
        ...(angle !== 0 && { angle }),
        mediaName,
        ...(crop && { crop }),
        ...(isOn(attribute('flipH')) && { flipH: 1 }),
        ...(isOn(attribute('flipV')) && { flipV: 1 }),
    };
}

type Marker = { col: number; colOff: number; row: number; rowOff: number };

// A cell in Excel's grid and the EMU into it.
function markerOf(element: XmlElement | undefined): Marker | undefined {
    const text = (local: string) => {
        const child = element && xmlChild(element, XDR_NS, local);
        return child && xmlTrimmedText(child);
    };
    const col = Number(text('col'));
    const row = Number(text('row'));
    if (!Number.isInteger(col) || col < 0 || col >= REFERENCE_COLUMN_COUNT) return undefined;
    if (!Number.isInteger(row) || row < 0 || row >= REFERENCE_ROW_COUNT) return undefined;
    return { col, colOff: emu(text('colOff')) ?? 0, row, rowOff: emu(text('rowOff')) ?? 0 };
}

// In grid px from A1, through the sheet's own widths and heights. A two-cell anchor spans its corners, whichever
// comes first.
function anchorBox(
    anchor: XmlElement,
    from: Marker | undefined,
    to: Marker | undefined,
    { fields, rows, columns }: SheetContent,
): Box | undefined {
    const point = ({ col, colOff, row, rowOff }: Marker) => ({
        x: linesLength(columns, fields.defaultColWidth ?? SHEET_DEFAULT_COL_WIDTH, col) + colOff / EMU_PER_PX,
        y: linesLength(rows, fields.defaultRowHeight ?? SHEET_DEFAULT_ROW_HEIGHT, row) + rowOff / EMU_PER_PX,
    });
    const size = sizeOf(anchor);
    if (anchor.local === 'twoCellAnchor') {
        if (!from || !to) return undefined;
        const [start, end] = [point(from), point(to)];
        return floatingBox({
            x: Math.min(start.x, end.x),
            y: Math.min(start.y, end.y),
            width: Math.abs(end.x - start.x),
            height: Math.abs(end.y - start.y),
        });
    }
    if (anchor.local === 'oneCellAnchor') return from && size && floatingBox({ ...point(from), ...size });
    const position = xmlChild(anchor, XDR_NS, 'pos');
    const x = emu(position && xmlAttr(position, '', 'x'));
    const y = emu(position && xmlAttr(position, '', 'y'));
    return x !== undefined && y !== undefined && size
        ? floatingBox({ x: x / EMU_PER_PX, y: y / EMU_PER_PX, ...size })
        : undefined;
}

// The laid-out pixels of the first `count` lines, a hidden one none and one without a size the default.
function linesLength(lines: SheetContent['rows'], fallback: number, count: number): number {
    let length = count * fallback;
    for (const [[first, last], { size, hidden }] of lines) {
        if (first >= count) break;
        length += (Math.min(last, count - 1) - first + 1) * ((hidden ? 0 : (size ?? fallback)) - fallback);
    }
    return length;
}

function sizeOf(anchor: XmlElement): Pick<Box, 'width' | 'height'> | undefined {
    const ext = xmlChild(anchor, XDR_NS, 'ext');
    const cx = emu(ext && xmlAttr(ext, '', 'cx'));
    const cy = emu(ext && xmlAttr(ext, '', 'cy'));
    return cx === undefined || cy === undefined ? undefined : { width: cx / EMU_PER_PX, height: cy / EMU_PER_PX };
}

// Rounded to whole px and held on the grid by sheetFloatingBox, the clamp every sheet writer uses.
function floatingBox({ x, y, width, height }: Box): Box {
    return sheetFloatingBox({
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
    });
}
