// A worksheet past its grid: the default column width and row height, the tab color, the columns' widths, hidden flags
// and looks, the merges, the frozen panes and gridlines, the filter's span and the hyperlinks. A link lands on its cell
// whether the grid holds one there or not, so the links are read before the grid, which takes each into its cell. Only
// what the file holds is walked: a merge's cells after its area is charged.

import type { SheetFinder } from '@workspace/formula/text';
import { parseA1Range, parseRangeText } from '@workspace/formula/text';
import { ptToPx } from '@workspace/lib/docs/eigendoc';
import type { CellLink } from '@workspace/lib/sheets';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import { MAX_LINE_SIZE } from '@workspace/lib/sheets/limits';
import type { LineAttrs, Rect, SheetFields, Span } from '@workspace/lib/sheets/ops';
import type { XmlElement } from '../../core/xml';
import { xmlAttr, xmlChild, xmlChildren } from '../../core/xml';
import type { Lost } from '../../document/transform/protocol';
import { isOn, R_NS, SML_NS } from '../../ooxml/ooxml';
import type { Relationship } from '../../ooxml/opc';
import {
    columnWidthToPx,
    DEFAULT_BASE_COL_WIDTH,
    DEFAULT_FONT_SIZE_PT,
    DEFAULT_ROW_HEIGHT_PT,
    googleColumnWidthToPx,
    MAX_ROW_HEIGHT_PT,
} from '../../ooxml/spreadsheetml';
import { cellKey } from './cells';
import type { Look, ThemePalette } from './styles';
import { resolveColor } from './styles';

type WorksheetContext = {
    // The sheet's id, which a link to a place on its own sheet names.
    id: string;
    // A sheet by the name the file writes, which a link names.
    findSheet: SheetFinder;
    // Counts a link to a sheet the workbook doesn't have, or to a defined name, which the cell is left without.
    lost: Lost;
    // The default font's widest digit, which a column width counts.
    digitWidth: number;
    // Google Sheets wrote the book, so a column width is the pixels Google draws, not Excel's.
    google: boolean;
    // The Normal font's size in points, which a default row the file doesn't name fits.
    normalSize: number;
    // The sheet part's own.
    rels: ReadonlyMap<string, Relationship>;
    palette: ThemePalette;
    // By cellXfs index, which a column's style names.
    looks: readonly Look[];
    // Called with the cells and the characters each part emits; throws past the budget.
    charge(cells: number, text: number): void;
};

export type Worksheet = {
    fields: Omit<SheetFields, 'name' | 'order' | 'hide'> & { defaultColWidth: number; defaultRowHeight: number };
    // Ascending, each column once.
    columns: [Span, LineAttrs][];
    // The looks of the columns that name a style, ascending, each column once.
    looks: [Span, Look][];
    merges: Rect[];
    filter?: Rect;
    // By cellKey, already charged.
    links: Map<number, CellLink>;
};

export function readWorksheet(rest: XmlElement | undefined, context: WorksheetContext): Worksheet {
    const format = rest && xmlChild(rest, SML_NS, 'sheetFormatPr');
    const sheetWidth = Number.parseFloat((format && xmlAttr(format, '', 'defaultColWidth')) ?? '');
    const worksheet: Worksheet = {
        fields: readDefaults(format, sheetWidth, context),
        columns: [],
        looks: [],
        merges: [],
        links: new Map(),
    };
    if (!rest) return worksheet;
    const { fields } = worksheet;
    const properties = xmlChild(rest, SML_NS, 'sheetPr');
    const color = resolveColor(properties && xmlChild(properties, SML_NS, 'tabColor'), context.palette);
    if (color) fields.color = color;
    readColumns(rest, sheetWidth, context, worksheet);
    worksheet.merges = readMerges(rest, context);
    readHyperlinks(rest, context, worksheet.links);
    const views = xmlChild(rest, SML_NS, 'sheetViews');
    const view = views && xmlChild(views, SML_NS, 'sheetView');
    if (view && isOn(xmlAttr(view, '', 'showGridLines')) === false) fields.grid = 0;
    const pane = view && xmlChild(view, SML_NS, 'pane');
    const state = pane && xmlAttr(pane, '', 'state');
    if (pane && (state === 'frozen' || state === 'frozenSplit')) {
        // ySplit freezes the top rows, xSplit the left columns.
        const xSplit = Number.parseInt(xmlAttr(pane, '', 'xSplit') ?? '', 10) || 0;
        const ySplit = Number.parseInt(xmlAttr(pane, '', 'ySplit') ?? '', 10) || 0;
        if (ySplit > 0) fields.frozenRows = Math.min(ySplit, REFERENCE_ROW_COUNT);
        if (xSplit > 0) fields.frozenColumns = Math.min(xSplit, REFERENCE_COLUMN_COUNT);
    }
    // Only the span is read. A column's criteria need the editor's condition model, and a filter without them is what
    // the editor's own new filter holds.
    const autoFilter = xmlChild(rest, SML_NS, 'autoFilter');
    const filter = autoFilter && parseA1Range(xmlAttr(autoFilter, '', 'ref') ?? '');
    if (filter) worksheet.filter = [filter.start.row, filter.start.column, filter.end.row, filter.end.column];
    return worksheet;
}

// Always set, so a sheet keeps Excel's pitch. Without defaultColWidth, Excel pads baseColWidth's digits with 5 px of
// margin and gridline and rounds up to 8 px (ECMA-376 Part 1 § 18.3.1.81). Without defaultRowHeight, Excel's row
// follows the Normal font, its 15 pt at Calibri 11 in proportion to the size, up to its tallest row.
function readDefaults(
    format: XmlElement | undefined,
    sheetWidth: number,
    context: WorksheetContext,
): Worksheet['fields'] {
    const number = (name: string) => Number.parseFloat((format && xmlAttr(format, '', name)) ?? '');
    const base = number('baseColWidth');
    const points = number('defaultRowHeight');
    const fitted = (DEFAULT_ROW_HEIGHT_PT * context.normalSize) / DEFAULT_FONT_SIZE_PT;
    const padded = Math.ceil(((base >= 0 ? base : DEFAULT_BASE_COL_WIDTH) * context.digitWidth + 5) / 8) * 8;
    return {
        defaultColWidth:
            sheetWidth > 0 ? columnPx(sheetWidth, sheetWidth, context) : Math.min(padded, MAX_LINE_SIZE.column),
        defaultRowHeight: Math.round(ptToPx(Math.min(points > 0 ? points : fitted, MAX_ROW_HEIGHT_PT))),
    };
}

// By min, each column takes the first <col> that reaches it. A <col> without a width keeps the sheet's default width.
function readColumns(
    rest: XmlElement,
    sheetWidth: number,
    context: WorksheetContext,
    { columns, looks }: Worksheet,
): void {
    const bound = (col: XmlElement, name: string) => Number.parseInt(xmlAttr(col, '', name) ?? '', 10);
    const cols = xmlChildren(rest, SML_NS, 'cols')
        .flatMap((group) => xmlChildren(group, SML_NS, 'col'))
        .filter((col) => Number.isInteger(bound(col, 'min')) && Number.isInteger(bound(col, 'max')))
        .sort((a, b) => bound(a, 'min') - bound(b, 'min'));
    let next = 1;
    for (const col of cols) {
        const from = Math.max(bound(col, 'min'), next);
        const to = Math.min(bound(col, 'max'), REFERENCE_COLUMN_COUNT);
        next = Math.max(next, to + 1);
        if (from > to) continue;
        const width = Number.parseFloat(xmlAttr(col, '', 'width') ?? '');
        const drawn = width > 0 ? columnPx(width, sheetWidth, context) : 0;
        // A custom width that draws no pixel is a column Excel draws as none, as the editor draws a hidden one.
        const none = drawn === 0 && (width > 0 || isOn(xmlAttr(col, '', 'customWidth')) === true);
        const hidden = isOn(xmlAttr(col, '', 'hidden')) === true || none;
        // Style 0 is the sheet's default, which a cell without a look wears already.
        const style = bound(col, 'style');
        const look = style > 0 ? context.looks[style] : undefined;
        if (look) looks.push([[from - 1, to - 1], look]);
        if (drawn > 0 || hidden)
            columns.push([[from - 1, to - 1], { ...(drawn > 0 && { size: drawn }), ...(hidden && { hidden: 1 }) }]);
    }
}

// No column is wider than a person may set, whatever width a file names.
function columnPx(width: number, sheetWidth: number, { google, digitWidth }: WorksheetContext): number {
    const px = google ? googleColumnWidthToPx(width, sheetWidth) : columnWidthToPx(width, digitWidth);
    return Math.min(px, MAX_LINE_SIZE.column);
}

// A merge's cells are charged from its area before any is visited. One over a cell an earlier merge holds is dropped,
// as Excel repairs it.
function readMerges(rest: XmlElement, context: WorksheetContext): Rect[] {
    const mergeCells = xmlChild(rest, SML_NS, 'mergeCells');
    const merges: Rect[] = [];
    const covered = new Set<number>();
    for (const mergeCell of mergeCells ? xmlChildren(mergeCells, SML_NS, 'mergeCell') : []) {
        const range = parseA1Range(xmlAttr(mergeCell, '', 'ref') ?? '');
        if (!range || range.sheet !== undefined) continue;
        const { row: top, column: left } = range.start;
        const { row: bottom, column: right } = range.end;
        context.charge((bottom - top + 1) * (right - left + 1), 0);
        const keys: number[] = [];
        for (let row = top; row <= bottom; row++)
            for (let column = left; column <= right; column++) keys.push(cellKey(row, column));
        if (keys.some((key) => covered.has(key))) continue;
        for (const key of keys) covered.add(key);
        merges.push([top, left, bottom, right]);
    }
    return merges;
}

// A link lands on its ref's first cell, and of two on one cell the later wins, as Excel writes a range's new link after
// the stale one. A location is a place in the workbook, or with an external relationship the target's fragment.
function readHyperlinks(rest: XmlElement, context: WorksheetContext, links: Worksheet['links']): void {
    const hyperlinks = xmlChild(rest, SML_NS, 'hyperlinks');
    for (const element of hyperlinks ? xmlChildren(hyperlinks, SML_NS, 'hyperlink') : []) {
        const range = parseA1Range(xmlAttr(element, '', 'ref') ?? '');
        if (!range || range.sheet !== undefined) continue;
        const location = xmlAttr(element, '', 'location');
        const rel = context.rels.get(xmlAttr(element, R_NS, 'id') ?? '');
        const target = rel?.external ? rel.target : undefined;
        // A relationship to `#` beside the location, as ExcelJS writes an internal link, is the location.
        const web = target !== undefined && !target.startsWith('#');
        const written = web ? `${target}${location ? `#${location}` : ''}` : (location ?? target)?.replace(/^#/, '');
        if (written === undefined || written.trim().length === 0) continue;
        const link = web ? { type: 'webpage' as const, address: written } : placeLink(written, context);
        if (!link) {
            context.lost('links-dropped');
            continue;
        }
        const key = cellKey(range.start.row, range.start.column);
        context.charge(links.has(key) ? 0 : 1, written.length);
        links.set(key, link);
    }
}

// A place in the workbook by its sheet's id: a sheet by its name, quoted or not, else a range, on this sheet when it
// names none. A web address's scheme is checked where it is followed or exported, by resolveWebLink.
function placeLink(location: string, { id, findSheet }: WorksheetContext): CellLink | undefined {
    const quoted = /^'((?:[^']|'')*)'$/.exec(location);
    const sheet = findSheet(quoted ? quoted[1].replaceAll("''", "'") : location);
    if (sheet) return { type: 'sheet', sheet: sheet.id };
    const range = parseRangeText(location, findSheet);
    if (range === null || range.missing !== undefined) return undefined;
    return { type: 'range', ref: { sheet: range.sheet ?? id, rect: range.rect } };
}
