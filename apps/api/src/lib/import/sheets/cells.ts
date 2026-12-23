// A worksheet's grid, read a batch of rows at a time: each cell's value, formula, look and rich text, the row heights,
// the hidden rows and the rows' own looks, with a count of the results no edit can change. Only what the file holds is
// walked, never the row or column numbers. The xlsx reader calls it for each worksheet, after the links, which land on
// a cell the grid may not hold.

import { ERROR_LITERALS, parseA1Range } from '@workspace/formula/text';
import { ptToPx } from '@workspace/lib/docs/eigendoc';
import type { CellLink } from '@workspace/lib/sheets';
import { columnLabelToIndex, REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { CellContent, Run, RunStyle, Scalar, Span } from '@workspace/lib/sheets/ops';
import { ApiError } from '../../core/errors';
import type { XmlElement } from '../../core/xml';
import { xmlAttr, xmlChild, xmlChildren, xmlText } from '../../core/xml';
import type { Lost } from '../../document/transform/protocol';
import { isOn, SML_NS } from '../../ooxml/ooxml';
import { DAY_MS, DAYS_1904, EXCEL_EPOCH_MS, MAX_ROW_HEIGHT_PT } from '../../ooxml/spreadsheetml';
import { IMPORT_MESSAGES, TOO_MANY_CELLS } from '../messages';
import type { SharedString } from './strings';
import { readString, sharedStringText } from './strings';
import type { Look, ThemePalette } from './styles';
import { DATE_LOOK, NO_LOOK } from './styles';

type GridContext = {
    looks: readonly Look[];
    // The columns' own looks, ascending, which the cells the file leaves out wear below their row's.
    columns: readonly [Span, Look][];
    strings: readonly SharedString[];
    date1904: boolean;
    palette: ThemePalette;
    // Called for each place the grid emits, with the characters it writes, for a rich string's runs, and for each
    // row's height and hidden flag; a linked place is charged already. Throws past the budget.
    charge(cells: number, text: number): void;
    // Called with the characters of each cell's value text, a rich string's runs too, which the workbook bounds.
    chargeValue(text: number): void;
    // The stored key of a file's formula at its cell, its defined names written in, or none for one too long to store.
    // A plain formula is no array formula, so Excel read it as one without dynamic arrays did.
    stored(formula: string, row: number, column: number, plain: boolean): string | undefined;
    // Whether a cell holding this stored key keeps the value it came with, whatever cell is edited.
    fixed(key: string): boolean;
    // Counts a formula left out, and a result that stays as the file saved it.
    lost: Lost;
    // Charges the columns of a range the grid is to follow, and refuses one past the budget, whose cells then go
    // uncounted: no file is refused for a count.
    spendColumns(columns: number): boolean;
    // The links, by cellKey: the grid's cell at one takes it, and the rest are cells of their own. Emptied by the read.
    links: Map<number, CellLink>;
};

// A place the grid holds: a cell, or a look alone, which a fill, a font color or a border shows on an empty cell.
export type GridCell = { row: number; column: number; look: Look; cell?: CellContent };

export type Grid = {
    cells: GridCell[];
    // In points, as written.
    heights: Map<number, number>;
    // The sized rows the file marks customHeight: a height the user set by hand, which an edit never refits.
    custom: Set<number>;
    hidden: Set<number>;
    // The rows the file marks customFormat, each with its look, which the cells of the row the file leaves out wear.
    looks: Map<number, Look>;
    // A 1904 workbook's date cells, by cellKey, whose serials the reader moved to the 1900 system.
    dates: Set<number>;
};

// The grid's key of a cell, unique within a sheet.
export function cellKey(r: number, c: number): number {
    return r * REFERENCE_COLUMN_COUNT + c;
}

// What the span holding `index` carries, among ascending spans that never overlap; undefined between them.
export function spanAt<T>(spans: readonly [Span, T][], index: number): T | undefined {
    let low = 0;
    let high = spans.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (spans[middle][0][1] < index) low = middle + 1;
        else high = middle;
    }
    return low < spans.length && spans[low][0][0] <= index ? spans[low][1] : undefined;
}

// `rows` are the <row> elements of <sheetData>, in the file's order.
export function readGrid(rows: Iterable<XmlElement>, context: GridContext): Grid {
    const grid: Grid = {
        cells: [],
        heights: new Map(),
        custom: new Set(),
        hidden: new Set(),
        looks: new Map(),
        dates: new Set(),
    };
    // Style 0 dresses a column that names no style.
    const columnLook = (column: number) => spanAt(context.columns, column) ?? context.looks[0] ?? NO_LOOK;
    // A row's or a cell's style; one it leaves out is style 0, as ECMA-376 and Excel read it.
    const styleOf = (element: XmlElement) => context.looks[Number(xmlAttr(element, '', 's') ?? 0)] ?? NO_LOOK;
    // Cells come in order, each past the last; one that isn't may repeat an earlier cell, which keeps its first, so
    // from then on the places emitted are kept by key.
    let last = -1;
    let emitted: Set<number> | undefined;
    // A shared formula's copies name it by its si, after the anchor that holds its key. The key holds its references as
    // offsets from its cell, so every copy stores the anchor's.
    const shared = new Map<string, string | undefined>();
    // Per column, the last row filled by a formula of another cell, which the file wrote as values.
    const filled = new Map<number, number>();
    // A date cell whose format shows no date wears the look with the date format in place of its own.
    const dated = new Map<Look, Look>();
    let r = -1;
    for (const row of rows) {
        const reference = xmlAttr(row, '', 'r');
        r = trackIndex(reference === undefined ? undefined : Number(reference), r, REFERENCE_ROW_COUNT);
        const height = Math.min(Number.parseFloat(xmlAttr(row, '', 'ht') ?? ''), MAX_ROW_HEIGHT_PT);
        // A custom height that draws no pixel is a row Excel draws as none, as the editor draws a hidden one.
        const pixels = Math.round(ptToPx(height));
        const custom = isOn(xmlAttr(row, '', 'customHeight')) === true;
        const none = pixels === 0 && (height > 0 || custom);
        if ((none || isOn(xmlAttr(row, '', 'hidden'))) && !grid.hidden.has(r)) {
            context.charge(1, 0);
            grid.hidden.add(r);
        }
        if (pixels > 0) {
            if (!grid.heights.has(r)) context.charge(1, 0);
            grid.heights.set(r, height);
            if (custom) grid.custom.add(r);
        }
        // A row's style counts only when the row marks it custom, and then style 0 too, plain over its columns' looks.
        const rowLook = isOn(xmlAttr(row, '', 'customFormat')) === true ? styleOf(row) : undefined;
        if (rowLook && !grid.looks.has(r)) grid.looks.set(r, rowLook);
        let c = -1;
        for (const element of xmlChildren(row, SML_NS, 'c')) {
            const cellReference = xmlAttr(element, '', 'r');
            c = trackIndex(columnNumber(cellReference), c, REFERENCE_COLUMN_COUNT);
            // A cell naming another row than its row's is no Excel's.
            const named = rowNumber(cellReference);
            if (named !== undefined && named !== r + 1) continue;
            const key = cellKey(r, c);
            if (key <= last) emitted ??= new Set(grid.cells.map((entry) => cellKey(entry.row, entry.column)));
            last = Math.max(last, key);
            if (emitted?.has(key)) continue;
            // A cell the file writes wears its own style, style 0 when it names none, as Excel shows it; the row's
            // look, else the column's, is what the cells the file leaves out wear.
            const under = rowLook ?? columnLook(c);
            const look = styleOf(element);
            const f = xmlChild(element, SML_NS, 'f');
            const type = f && xmlAttr(f, '', 't');
            if (f && (type === 'array' || type === 'dataTable')) fillRange(f, r, c, filled, context);
            const read = readCell(element, look, context, formulaOf(f, r, c, shared, context));
            const link = context.links.get(key);
            // An empty cell is kept only where it shows otherwise than the bands below it.
            if (!read && !link && (look === under || (!showsEmpty(look) && !showsEmpty(under)))) continue;
            context.charge(link ? 0 : 1, read ? textLength(read.cell.v) + textLength(read.cell.f) : 0);
            if (read) {
                context.chargeValue(valueLength(read.cell));
                // An array formula too long to store leaves its own cell a value, which is counted as dropped.
                const { f: key } = read.cell;
                const fixed = key === undefined ? type !== 'array' && r <= (filled.get(c) ?? -1) : context.fixed(key);
                if (fixed && holdsResult(read.cell)) context.lost('results-fixed');
            }
            context.links.delete(key);
            const cell = read || link ? { ...read?.cell, ...(link && { link }) } : undefined;
            let worn = look;
            if (read?.date) {
                if (context.date1904) grid.dates.add(key);
                if (!look.isDate) {
                    worn = dated.get(look) ?? { ...look, attrs: { ...look.attrs, ...DATE_LOOK } };
                    dated.set(look, worn);
                }
            }
            emit(grid, emitted, { row: r, column: c, look: worn, cell });
        }
    }
    for (const [key, link] of context.links) {
        const row = Math.floor(key / REFERENCE_COLUMN_COUNT);
        const column = key % REFERENCE_COLUMN_COUNT;
        emit(grid, emitted, { row, column, look: grid.looks.get(row) ?? columnLook(column), cell: { link } });
    }
    context.links.clear();
    return grid;
}

// Whether a look shows on a cell with nothing in it: a fill, a font color or a border.
function showsEmpty({ attrs: { bg, fc, bdt, bdb, bdl, bdr, bdd } }: Look): boolean {
    return bg !== undefined || fc !== undefined || (bdt ?? bdb ?? bdl ?? bdr ?? bdd) !== undefined;
}

function emit(grid: Grid, emitted: Set<number> | undefined, entry: GridCell): void {
    grid.cells.push(entry);
    emitted?.add(cellKey(entry.row, entry.column));
}

// A cell's content, or none when it holds no value, text or formula, and whether its value is a date.
function readCell(
    element: XmlElement,
    look: Look,
    context: GridContext,
    formula: string | undefined,
): { cell: CellContent; date: boolean } | undefined {
    const type = xmlAttr(element, '', 't');
    const v = xmlChild(element, SML_NS, 'v');
    const raw = v ? xmlText(v) : '';
    let value: Scalar | undefined;
    let string: SharedString | undefined;
    let date = false;
    if (type === 'inlineStr') {
        const is = xmlChild(element, SML_NS, 'is');
        string = is && readString(is, context.palette);
        value = (string && sharedStringText(string)) || undefined;
    } else if (raw !== '' || (v && formula !== undefined && type === 'str')) {
        // An empty <v> under a text formula is the empty text it computed, as in IF(A1,"",1).
        if (type === 's') {
            string = context.strings[Number(raw)];
            value = string === undefined ? undefined : sharedStringText(string);
        } else if (type === 'str' || type === 'e') value = raw;
        else if (type === 'b') value = Number.parseInt(raw, 10) !== 0;
        else if (type === 'd') {
            value = isoSerial(raw);
            date = value !== undefined;
        } else {
            // A value Excel never writes, INF or 1e999, is the text it is, and a negative zero is zero.
            const number = DECIMAL.test(raw.trim()) ? Number(raw) + 0 : Number.NaN;
            value = Number.isFinite(number) ? number : raw;
        }
    }
    if (typeof value === 'number' && !date && look.isDate) {
        date = true;
        if (context.date1904) value += DAYS_1904;
    }
    // A rich string's text is its runs', as the editor keeps one, and a formula's is its cached result, plain.
    const runs =
        formula === undefined && typeof string === 'object' && value
            ? runsOf(string.runs, look.font, context)
            : undefined;
    if (runs) return { cell: { s: runs }, date };
    if (value === undefined && formula === undefined) return undefined;
    const cell: CellContent = {};
    if (value !== undefined) cell.v = value;
    // An error keeps its type, so a formula reading the cell sees an error, not text that reads as one.
    if (type === 'e' && typeof value === 'string' && ERRORS.has(value)) cell.e = 1;
    if (formula !== undefined) cell.f = formula;
    return { cell, date };
}

// The runs with text, a copy per cell, charged each as a cell before they are built; plain text takes the cell's font.
function runsOf(runs: readonly (string | Run)[], font: RunStyle, context: GridContext): Run[] {
    const shown = runs.filter((run) => (typeof run === 'string' ? run : run.v));
    context.charge(
        shown.length,
        shown.reduce((text, run) => text + (typeof run === 'string' ? run : run.v).length, 0),
    );
    return shown.map((run) => (typeof run === 'string' ? { ...font, v: run } : run));
}

// The range an array formula or a data table fills from its first cell, followed down each of its columns.
function fillRange(f: XmlElement, r: number, c: number, filled: Map<number, number>, context: GridContext): void {
    const range = parseA1Range(xmlAttr(f, '', 'ref') ?? '');
    if (!range || range.sheet !== undefined || range.start.row !== r || range.start.column !== c) return;
    if (!context.spendColumns(range.end.column - c + 1)) return;
    for (let column = c; column <= range.end.column; column++)
        filled.set(column, Math.max(filled.get(column) ?? -1, range.end.row));
}

// Whether a cell shows a value a reader would take for an answer: an error or an empty text already looks wrong.
function holdsResult({ v, s, e }: CellContent): boolean {
    return s !== undefined || (v !== undefined && v !== '' && e === undefined);
}

// A shared formula's anchor holds its text and range, and a copy the anchor's key. A data table's cells hold values
// Excel computed, with no formula of their own.
function formulaOf(
    f: XmlElement | undefined,
    r: number,
    c: number,
    shared: Map<string, string | undefined>,
    context: GridContext,
): string | undefined {
    if (!f) return undefined;
    const type = xmlAttr(f, '', 't');
    if (type === 'dataTable') return undefined;
    const si = xmlAttr(f, '', 'si') ?? '';
    if (type === 'shared' && !xmlAttr(f, '', 'ref')) {
        const key = shared.get(si);
        if (key === undefined) context.lost('formulas-dropped');
        return key;
    }
    const text = xmlText(f);
    const key = text ? context.stored(text, r, c, type !== 'array') : undefined;
    if (text && key === undefined) context.lost('formulas-dropped');
    if (type === 'shared') shared.set(si, key);
    return key;
}

const ERRORS: ReadonlySet<string> = new Set(ERROR_LITERALS);

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

// A date cell, as Strict and LibreOffice write one: ISO 8601, read as a serial in the 1900 system.
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?)?/;

function isoSerial(text: string): number | undefined {
    const match = ISO_DATE.exec(text);
    if (!match) return undefined;
    const [, year, month, day, hour = '0', minute = '0', second = '0'] = match;
    const ms =
        Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)) + Number(second) * 1000;
    return (ms - EXCEL_EPOCH_MS) / DAY_MS;
}

// The letters of a cell reference, 1-based; the digits are the row's. Four letters are past the last column already,
// so no more are read.
function columnNumber(reference: string | undefined): number | undefined {
    if (reference === undefined) return undefined;
    const letters = /^[a-z]{1,4}/i.exec(reference);
    return letters ? columnLabelToIndex(letters[0]) + 1 : Number.NaN;
}

// The digits after a cell reference's letters; undefined for none.
function rowNumber(reference: string | undefined): number | undefined {
    const at = reference?.search(/\d/) ?? -1;
    return reference === undefined || at < 0 ? undefined : Number(reference.slice(at));
}

// 0-based. A row or cell without its reference is the one after the previous.
function trackIndex(number: number | undefined, previous: number, count: number): number {
    const index = number === undefined ? previous + 1 : number - 1;
    if (!Number.isInteger(index) || index < 0) throw new ApiError(400, IMPORT_MESSAGES.xlsx.invalid);
    if (index >= count) throw new ApiError(413, TOO_MANY_CELLS);
    return index;
}

function textLength(value: unknown): number {
    return typeof value === 'string' ? value.length : 0;
}

// The characters of a cell's value text: a rich string's runs, or its value. A formula's cached text counts too,
// though only a kept formula holds it once the book computes, and an error's few characters do.
function valueLength({ v, s }: CellContent): number {
    return s ? s.reduce((text, run) => text + run.v.length, 0) : textLength(v);
}
