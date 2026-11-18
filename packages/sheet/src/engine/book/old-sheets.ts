// The old state's sheets, as the editor's context holds them, as the content a workbook loads, so the editor reads a
// real book that shows what the old state shows while the old writers write the old state. Every value is the old
// engine's, so the content says it is computed. The context rebuilds its book through bookOf whenever its sheets
// change, and the server's readers build theirs through it.
// A peer's op or a stored snapshot can hold what no writer of ours does: what a book cannot hold is dropped here, once.

import { GRID_COLUMNS, GRID_ROWS, sheetFinder, storedText } from '@workspace/formula/text';
import { isRecord } from '@workspace/lib/guards';
import { BORDER_LOOK_KEYS, freezesColumns, freezesRows, isMerge, parseCellKey } from '@workspace/lib/sheets';
import type { BookContent } from '@workspace/lib/sheets/book-codec';
import type {
    CellAttrs,
    CellRecord,
    LineAttrs,
    Placed,
    Records,
    RecordType,
    Rect,
    Run,
    SheetContent,
    SheetFields,
    Span,
} from '@workspace/lib/sheets/ops';
import type { CellBorderSides, InlineStringSegment } from '@workspace/lib/sheets/types';
import { generateKeyBetween } from '@workspace/lib/vector';
import type { Cell, ExtendedSheetConfig, ShiftedSheet, SingleRange } from '../types';
import { valueIsError } from '../validation';
import type { Book } from './handle';
import { cellsOf } from './handle';
import { Workbook } from './workbook';

// The book the old state shows. A state the book cannot hold, such as two sheets whose names differ only in case,
// throws as an unreadable snapshot does.
export function bookOf(sheets: readonly ShiftedSheet[]): Book {
    return cellsOf(new Workbook(bookContentOf(sheets)));
}

// The old state's sheets, in any order: the book lists them by their `order`, ties in the order given.
export function bookContentOf(sheets: readonly ShiftedSheet[]): BookContent {
    const findSheet = sheetFinder(sheets);
    // A comment is one record on one cell, so a card an old paste left on several cells sits on the first of them, by
    // sheet id, row and column.
    const comments = new Map<string, Record<string, Records['comment']>>();
    const placed = new Set<string>();
    for (const sheet of sheets.toSorted((a, b) => (a.id < b.id ? -1 : 1))) {
        const own: Record<string, Records['comment']> = {};
        comments.set(sheet.id, own);
        // A peer's added sheet or matrix may hold a null row, which the replay keeps, as a tab does.
        for (const [row, cells] of (sheet.data ?? []).entries()) {
            for (const [column, cell] of (cells ?? []).entries()) {
                const cards = cell?.commentCardIds;
                for (const card of Array.isArray(cards) ? cards : []) {
                    if (!placed.has(card)) own[card] = { row, column };
                    placed.add(card);
                }
            }
        }
    }
    // An id names one record of its type in the whole book, where the old state keeps ids per sheet. An image's or a
    // chart's is a UUID an old writer is handed back, so only a clash is scoped. A type's name holds no space.
    const used = new Set<string>();
    const unique = (type: RecordType, id: string, scope: string) => {
        const free = used.has(`${type} ${id}`) ? scopedId(scope, id) : id;
        used.add(`${type} ${free}`);
        return free;
    };
    let order: string | null = null;
    const content = sheets
        .toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .map((sheet): SheetContent => {
            order = generateKeyBetween(order, null);
            const config: ExtendedSheetConfig = sheet.config ?? {};
            const data = sheet.data ?? [];
            const columnCount = data[0]?.length ?? 0;

            // The rows of each column that can wear a look or hold a cell, ascending: a stored row's cells and its
            // borders. A null or short row costs nothing past its length, and a border past the matrix shows nowhere.
            const borders = new Map<number, Map<number, CellBorderSides>>();
            for (const [key, sides] of Object.entries(mapOf(config.borderInfo))) {
                const [row, column] = parseCellKey(key);
                if (!isLine(column, columnCount)) continue;
                const on = borders.get(row) ?? new Map<number, CellBorderSides>();
                borders.set(row, on.set(column, sides));
            }
            const placed: number[][] = [];
            for (let row = 0; row < data.length; row += 1) {
                const stored = data[row] ?? [];
                const width = Math.min(stored.length, columnCount);
                for (let column = 0; column < width; column += 1) if (stored[column]) (placed[column] ??= []).push(row);
                for (const column of borders.get(row)?.keys() ?? []) (placed[column] ??= []).push(row);
            }
            const cells: Placed<CellRecord>[] = [];
            const looks: CellAttrs[] = [];
            const lookIds = new Map<string, number>();
            const bands: number[] = [];
            // The last column a band styles, so the column after it is plain again.
            let styled = -1;
            for (const [column, rows = []] of placed.entries()) {
                const runs: number[] = [];
                let last = 0;
                let next = 0;
                for (const row of rows) {
                    // A cell and its border are one place.
                    if (row < next) continue;
                    if (row > next && last !== 0) {
                        runs.push(next, 0);
                        last = 0;
                    }
                    next = row + 1;
                    const cell = data[row]?.[column] ?? null;
                    // A flag stored as 0 is off.
                    const look: CellAttrs = { ...runStyleOf(cell ?? {}) };
                    if (typeof cell?.ct?.fa === 'string') look.fa = cell.ct.fa;
                    if (cell?.ht != null) look.ht = cell.ht;
                    if (cell?.vt != null) look.vt = cell.vt;
                    if (cell?.tb != null) look.tb = cell.tb;
                    if (cell?.bg != null) look.bg = cell.bg;
                    if (cell?.rt != null) look.rt = cell.rt;
                    const sides = borders.get(row)?.get(column);
                    for (const [side, key] of BORDER_LOOK_KEYS) {
                        const value = sides?.[side];
                        if (value) look[key] = value;
                    }
                    let id = 0;
                    if (Object.keys(look).length > 0) {
                        const key = JSON.stringify(look);
                        id = lookIds.get(key) ?? looks.push(look);
                        lookIds.set(key, id);
                    }
                    if (id !== last) runs.push(row, id);
                    last = id;
                    if (!cell) continue;

                    // A rich cell's runs stand in place of its value, and a formula is the engine's stored text
                    // beside the old engine's value. A run or a value a peer stored as no object or no scalar is none.
                    const record: CellRecord = {};
                    const { v, f, ct, link, qp } = cell;
                    const segments = (ct?.t === 'inlineStr' && Array.isArray(ct.s) ? ct.s : []).filter(isRecord);
                    if (segments.length > 0) {
                        record.s = segments.map((segment) => ({
                            ...runStyleOf(segment),
                            v: typeof segment['v'] === 'string' ? segment['v'] : '',
                        }));
                    } else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                        record.v = v;
                    }
                    // A peer's old op can store any `f`, and the old engine reads only text.
                    if (typeof f === 'string' && f) record.f = storedText(f, row, column, findSheet);
                    // An error is a formula's error result or a value the old state marks as one: a text `#N/A` is text.
                    if (typeof v === 'string' && (record.f || ct?.t === 'e') && valueIsError(v)) record.e = 1;
                    if (link) record.link = link;
                    if (qp) record.qp = 1;
                    if (Object.keys(record).length > 0) cells.push([row, column, record]);
                }
                if (last !== 0) runs.push(next, 0);
                if (runs.length === 0) continue;
                if (styled + 1 < column) bands.push(styled + 1, 0);
                bands.push(column, runs.length / 2, ...runs);
                styled = column;
            }
            if (styled >= 0) bands.push(styled + 1, 0);

            const fields: SheetFields = { name: sheet.name, order };
            if (sheet.hide === 1) fields.hide = 1;
            if (sheet.color) fields.color = sheet.color;
            if (sheet.showGridLines === 0 || sheet.showGridLines === false) fields.grid = 0;
            if (isSize(sheet.defaultRowHeight)) fields.defaultRowHeight = sheet.defaultRowHeight;
            if (isSize(sheet.defaultColWidth)) fields.defaultColWidth = sheet.defaultColWidth;
            const focus = sheet.frozen?.range ?? { row_focus: 0, column_focus: 0 };
            const frozenRows = Math.max(focus.row_focus, 0);
            const frozenColumns = Math.max(focus.column_focus, 0);
            if (freezesRows(sheet.frozen) && isLine(frozenRows, GRID_ROWS)) fields.frozenRows = frozenRows + 1;
            if (freezesColumns(sheet.frozen) && isLine(frozenColumns, GRID_COLUMNS))
                fields.frozenColumns = frozenColumns + 1;

            // Merges that overlap, as two tabs merging at once leave them, are kept as stored: a reader draws them.
            const merge: Record<string, Records['merge']> = {};
            for (const [key, entry] of Object.entries(mapOf(config.merge))) {
                if (!isMerge(entry)) continue;
                const { r, c, rs, cs } = entry;
                merge[scopedId(sheet.id, key)] = { rect: [r, c, r + rs - 1, c + cs - 1] };
            }
            const filter: Record<string, Records['filter']> = {};
            const filterColumn: Record<string, Records['filterColumn']> = {};
            const range = sheet.filterRange;
            const filterRect =
                isRecord(range) && Array.isArray(range.row) && Array.isArray(range.column) && rectOf(range);
            if (filterRect && isGridRect(filterRect)) {
                filter[sheet.id] = { rect: filterRect };
                for (const [key, entry] of Object.entries(mapOf(sheet.filter))) {
                    if (!isRecord(entry) || !isLine(entry.cindex, GRID_COLUMNS)) continue;
                    const { byCondition } = entry;
                    filterColumn[scopedId(sheet.id, key)] = {
                        filter: sheet.id,
                        column: entry.cindex,
                        ...(isRecord(byCondition) && {
                            condition: { name: byCondition.conditionName, values: byCondition.values },
                        }),
                        rows: Object.keys(mapOf(entry.rowhidden))
                            .map(Number)
                            .filter((row) => isLine(row, GRID_ROWS))
                            .map((row): Span => [row, row]),
                    };
                }
            }
            // A rule's id is scoped on every sheet, so a tab move or a sheet in front renames none.
            const conditionalFormat: Record<string, Records['conditionalFormat']> = {};
            for (const [id, rule] of Object.entries(sheet.conditionalFormats ?? {})) {
                const ranges = rule.ranges.map(rectOf);
                conditionalFormat[scopedId(sheet.id, id)] =
                    rule.type === 'default'
                        ? {
                              type: 'default',
                              ranges,
                              order: rule.order,
                              format: rule.format,
                              conditionName: rule.conditionName,
                              conditionValue: rule.conditionValue,
                          }
                        : { type: rule.type, ranges, order: rule.order, format: rule.format };
            }
            const validation: Record<string, Records['validation']> = {};
            for (const [id, { ranges, order: at, rule }] of Object.entries(sheet.dataValidations ?? {})) {
                validation[scopedId(sheet.id, id)] = { ranges: ranges.map(rectOf), order: at, rule };
            }
            // The old objects themselves, as a record, so a reader keyed on one, such as a chart's drawing, keeps it
            // while it is unchanged. A peer can store anything under an id.
            const image: Record<string, Records['image']> = {};
            for (const [id, object] of Object.entries(sheet.images ?? {})) {
                if (isRecord(object)) image[unique('image', id, sheet.id)] = object;
            }
            const chart: Record<string, Records['chart']> = {};
            for (const [id, object] of Object.entries(sheet.charts ?? {})) {
                if (isRecord(object)) chart[unique('chart', id, sheet.id)] = object;
            }

            return {
                id: sheet.id,
                fields,
                cells,
                looks,
                bands,
                rows: linesOf(GRID_ROWS, config.rowlen, config.customHeight, config.rowhidden),
                columns: linesOf(GRID_COLUMNS, config.columnlen, config.customWidth, config.colhidden),
                records: {
                    merge,
                    filter,
                    filterColumn,
                    comment: comments.get(sheet.id),
                    conditionalFormat,
                    validation,
                    image,
                    chart,
                },
            };
        });
    return { g: 0, now: 0, seed: 0, computed: true, sheets: content };
}

// An id the book holds once for the whole book, where the old state keeps it per sheet. A sheet id holds no slash.
export function scopedId(sheet: string, id: string): string {
    return `${sheet}/${id}`;
}

export function oldId(scoped: string): string {
    return scoped.slice(scoped.indexOf('/') + 1);
}

function runStyleOf(style: Cell | InlineStringSegment): Omit<Run, 'v'> {
    const run: Omit<Run, 'v'> = {};
    if (style.bl) run.bl = 1;
    if (style.it) run.it = 1;
    if (typeof style.ff === 'number' || typeof style.ff === 'string') run.ff = style.ff;
    if (style.fs != null) run.fs = style.fs;
    if (style.fc != null) run.fc = style.fc;
    if (style.cl) run.cl = 1;
    if (style.un) run.un = 1;
    return run;
}

function rectOf({ row, column }: SingleRange): Rect {
    return [row[0], column[0], row[1], column[1]];
}

// A whole line of a grid of `count` lines. A peer or a stored snapshot can hold any number or text where a line goes.
function isLine(line: unknown, count: number): line is number {
    return typeof line === 'number' && Number.isInteger(line) && line >= 0 && line < count;
}

function isSize(size: unknown): size is number {
    return typeof size === 'number' && Number.isFinite(size) && size > 0;
}

// A map of the old state, which a peer can store as any value: one that is no object holds nothing.
function mapOf<T>(map: Record<string, T> | undefined): Record<string, T> {
    return isRecord(map) ? map : {};
}

function isGridRect([top, left, bottom, right]: Rect): boolean {
    return (
        isLine(top, GRID_ROWS) &&
        isLine(bottom, GRID_ROWS) &&
        isLine(left, GRID_COLUMNS) &&
        isLine(right, GRID_COLUMNS) &&
        top <= bottom &&
        left <= right
    );
}

// A line's keys from the old maps by line: a key that is no line of the grid is dropped, a size a peer stored as no
// finite number past 0 is the default, and a hidden line is one with any entry.
function linesOf(
    count: number,
    sizes: Record<string, number> | undefined,
    custom: Record<string, number> | undefined,
    hidden: Record<string, number> | undefined,
): SheetContent['rows'] {
    const lines = new Map<number, LineAttrs>();
    const at = (key: string) => {
        const line = Number(key);
        const attrs = lines.get(line) ?? {};
        if (isLine(line, count)) lines.set(line, attrs);
        return attrs;
    };
    for (const [key, size] of Object.entries(mapOf(sizes))) if (isSize(size)) at(key).size = size;
    for (const [key, set] of Object.entries(mapOf(custom))) if (set) at(key).custom = 1;
    for (const [key, set] of Object.entries(mapOf(hidden))) if (set != null) at(key).hidden = 1;
    return [...lines].sort(([a], [b]) => a - b).map(([line, attrs]) => [[line, line], attrs]);
}
