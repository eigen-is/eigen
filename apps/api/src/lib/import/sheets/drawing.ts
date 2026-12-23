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
    // The drawing part, which several sheets may name.
    path: string;
};

// Excel's chart sheet at its default page, for one whose anchor names no size.
export const CHART_SHEET_SIZE = { width: 977, height: 638 };

// Requires names prefixes, not namespaces: the drawing vocabulary this reader reads. A chartex choice (waterfall,
// funnel, …) falls back to its shape.
const drawingAlternative = alternativeFor(new Set(['xdr', 'a', 'r', 'c']));

const ANCHORS = new Set(['twoCellAnchor', 'oneCellAnchor', 'absoluteAnchor']);

// The drawing part a sheet's part names.
export function drawingPath(rest: XmlElement | undefined, rels: ReadonlyMap<string, Relationship>): string | undefined {
    const reference = rest && xmlChild(rest, SML_NS, 'drawing');
    return relTarget(rels, reference && xmlAttr(reference, R_NS, 'id'), 'drawing');
}

type DrawingContext = {
    pkg: OoxmlPackage;
    theme: DrawingTheme;
    // A sheet's id by the name the workbook writes.
    sheetId(name: string): string | undefined;
    // A chart's elements, or an anchor's tracks, charged only when the budget left covers them, else it is left out.
    spend(count: number): boolean;
    // Throws past the output budget, which a chart's parts' text counts toward: enough charts refuse the workbook.
    charge(cells: number, text: number): void;
    // A picture part's media file; none past the import's picture caps or for bytes that don't read.
    mediaName(part: MediaPart): string | undefined;
    lost: Lost;
};

// Each drawing's charts and pictures onto its sheet, in file order. One the reader can't place or draw is left out
// and counted. A drawing part is read once however many sheets name it, and a chart part however many anchors do.
export function placeDrawings(drawings: readonly Drawing[], context: DrawingContext): void {
    const parts = new Map<string, DrawingPart | undefined>();
    const costs = new Map<XmlElement, number>();
    const charts = new Map<XmlElement, ChartPartRead | undefined>();
    let placed = 0;
    for (const { sheet, chartSheet, path } of drawings) {
        if (!parts.has(path)) parts.set(path, readDrawingPart(path, context.pkg));
        const part = parts.get(path);
        if (!part) continue;
        for (let i = 0; i < part.chartExes; i++) context.lost('charts-dropped');
        let index: string | null = null;
        const paint = () => {
            index = generateKeyBetween(index, null);
            return index;
        };
        for (const { place, picture, chart: root } of part.anchors) {
            const tracks = chartSheet
                ? 0
                : [place.from, place.to].reduce((sum, at) => sum + (at ? at.col + at.row : 0), 0);
            if (picture !== undefined && !chartSheet) {
                const image =
                    picture && context.spend(tracks + 1) ? imageOf(picture, place, sheet, context) : undefined;
                if (image) (sheet.records.image ??= {})[crypto.randomUUID()] = { ...image, index: paint() };
                else context.lost('images-dropped');
                continue;
            }
            if (root === undefined) continue;
            if (root && !costs.has(root)) costs.set(root, chartCost(root));
            const cost = root && costs.get(root);
            const chart = root && cost && context.spend(cost + tracks) ? chartOf(root) : undefined;
            const box =
                chart &&
                (chartSheet
                    ? floatingBox({ x: 0, y: 0, ...(place.size ?? CHART_SHEET_SIZE) })
                    : anchorBox(place, sheet));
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

// What every sheet that names a drawing part places: its anchors that hold a picture or a chart, in file order, and
// how many Excel 2016 charts it names. None when the part is missing, damaged or no drawing.
type DrawingPart = { anchors: Anchor[]; chartExes: number };

// A picture or chart is null when its part can't come in. A chart is its part's root.
type Anchor = { place: Place; picture?: Picture | null; chart?: XmlElement | null };

function readDrawingPart(path: string, pkg: OoxmlPackage): DrawingPart | undefined {
    const root = optional(() => pkg.part(path));
    if (!root || !hasXmlName(root, XDR_NS, 'wsDr')) return undefined;
    const rels = optional(() => pkg.relationships(path)) ?? new Map<string, Relationship>();
    const anchors = ooxmlElements(root, drawingAlternative).flatMap((element): Anchor[] => {
        if (element.ns !== XDR_NS || !ANCHORS.has(element.local)) return [];
        const held = ooxmlElements(element, drawingAlternative);
        const pic = held.find((child) => hasXmlName(child, XDR_NS, 'pic'));
        // The c:chart the anchor's graphic frame shows.
        const frame = held.find((child) => hasXmlName(child, XDR_NS, 'graphicFrame'));
        const graphic = frame && xmlChild(frame, A_NS, 'graphic');
        const data = graphic && xmlChild(graphic, A_NS, 'graphicData');
        const reference = data && xmlChild(data, C_NS, 'chart');
        if (!pic && !reference) return [];
        return [
            {
                place: placeOf(element),
                picture: pic && readPicture(pic, rels, pkg),
                chart: reference && (chartPart(pkg, rels, xmlAttr(reference, R_NS, 'id'), 'xl/charts/') ?? null),
            },
        ];
    });
    return { anchors, chartExes: [...rels.values()].filter((rel) => rel.type.endsWith('/chartEx')).length };
}

// Its crop is null when it can't be stored.
type Picture = { part: MediaPart; angle: number; crop: string | null; flipH: boolean; flipV: boolean };

// Its part is its svgBlip's, else its blip's.
function readPicture(picture: XmlElement, rels: ReadonlyMap<string, Relationship>, pkg: OoxmlPackage): Picture | null {
    const fill = ooxmlChild(picture, XDR_NS, 'blipFill', drawingAlternative);
    const [svg, raster] = blipEmbeds(fill && xmlChild(fill, A_NS, 'blip'));
    const part = pictureMediaPart(pkg, rels, svg, 'xl/') ?? pictureMediaPart(pkg, rels, raster, 'xl/');
    if (!part) return null;
    const properties = xmlChild(picture, XDR_NS, 'spPr');
    const xfrm = properties && xmlChild(properties, A_NS, 'xfrm');
    const attribute = (name: string) => xfrm && xmlAttr(xfrm, '', name);
    return {
        part,
        angle: normalizeAngle(Number(attribute('rot')) / DEGREE || 0),
        crop: readCrop(fill && xmlChild(fill, A_NS, 'srcRect')),
        flipH: isOn(attribute('flipH')) === true,
        flipV: isOn(attribute('flipV')) === true,
    };
}

// Excel and LibreOffice anchor a picture turned sideways over its box turned a quarter, so its own box is that one
// turned back.
function imageOf(
    { part, angle, crop, flipH, flipV }: Picture,
    place: Place,
    sheet: SheetContent,
    context: DrawingContext,
): Omit<ImageRecord, 'index'> | undefined {
    const anchored = anchorBox(place, sheet);
    const mediaName = anchored && context.mediaName(part);
    if (!anchored || !mediaName) return undefined;
    if (crop === null) context.lost('crops-dropped');
    const { x, y, width, height } = floatingBox(anchoredBox(anchored, angle));
    return {
        x,
        y,
        width,
        height,
        ...(angle !== 0 && { angle }),
        mediaName,
        ...(crop && { crop }),
        ...(flipH && { flipH: 1 }),
        ...(flipV && { flipV: 1 }),
    };
}

// An anchor as the file states it, before a sheet's own lines give it a box: its corners in cells, or its size and,
// for an absolute one, its position in px.
type Place = {
    kind: string;
    from?: Marker;
    to?: Marker;
    size?: Pick<Box, 'width' | 'height'>;
    position?: Pick<Box, 'x' | 'y'>;
};

function placeOf(anchor: XmlElement): Place {
    const pair = (local: string, first: string, second: string) => {
        const element = xmlChild(anchor, XDR_NS, local);
        const a = emu(element && xmlAttr(element, '', first));
        const b = emu(element && xmlAttr(element, '', second));
        return a === undefined || b === undefined ? undefined : [a / EMU_PER_PX, b / EMU_PER_PX];
    };
    const size = pair('ext', 'cx', 'cy');
    const position = pair('pos', 'x', 'y');
    return {
        kind: anchor.local,
        from: markerOf(xmlChild(anchor, XDR_NS, 'from')),
        to: markerOf(xmlChild(anchor, XDR_NS, 'to')),
        size: size && { width: size[0], height: size[1] },
        position: position && { x: position[0], y: position[1] },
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
    { kind, from, to, size, position }: Place,
    { fields, rows, columns }: SheetContent,
): Box | undefined {
    const point = ({ col, colOff, row, rowOff }: Marker) => ({
        x: linesLength(columns, fields.defaultColWidth ?? SHEET_DEFAULT_COL_WIDTH, col) + colOff / EMU_PER_PX,
        y: linesLength(rows, fields.defaultRowHeight ?? SHEET_DEFAULT_ROW_HEIGHT, row) + rowOff / EMU_PER_PX,
    });
    if (kind === 'twoCellAnchor') {
        if (!from || !to) return undefined;
        const [start, end] = [point(from), point(to)];
        return floatingBox({
            x: Math.min(start.x, end.x),
            y: Math.min(start.y, end.y),
            width: Math.abs(end.x - start.x),
            height: Math.abs(end.y - start.y),
        });
    }
    if (kind === 'oneCellAnchor') return from && size && floatingBox({ ...point(from), ...size });
    return position && size && floatingBox({ ...position, ...size });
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

// Rounded to whole px and held on the grid by sheetFloatingBox, the clamp every sheet writer uses.
function floatingBox({ x, y, width, height }: Box): Box {
    return sheetFloatingBox({
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
    });
}
