// The old state's sheets as the content a workbook loads, for the tests of the old writers until they go: their
// context holds a book beside its old sheets. No reader of a product builds one. Every value is the old engine's, so
// the content says it is computed.
// A peer's op or a stored snapshot can hold what no writer of ours does: what a book cannot hold is dropped here, once.

import { ERROR_LITERALS, GRID_COLUMNS, GRID_ROWS, isLine, sheetFinder, storedText } from '@workspace/formula/text';
import { isRecord } from '@workspace/lib/guards';
import type { Sheet, SheetConfig } from '@workspace/lib/sheets';
import { BORDER_LOOK_KEYS, freezesColumns, freezesRows, isMerge, parseCellKey } from '@workspace/lib/sheets';
import type { BookContent } from '@workspace/lib/sheets/book-codec';
import type {
    CellAttrs,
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
import type { ListedCell, ListedSheet } from '@workspace/lib/test/sheet-runs';
import { bookFrom } from '@workspace/lib/test/sheet-runs';
import { generateKeyBetween } from '@workspace/lib/vector';
import type { Book } from '../../../engine/book/handle';
import { cellsOf } from '../../../engine/book/handle';
import { Workbook } from '../../../engine/book/workbook';
import type { Cell, EditorSheetConfigExtras, FilterEntry, SingleRange } from '../../../engine/types';

// The old sheet as the tests of readers still describe their cells: lib's stored fields and the editor's extras.
type ExtendedSheetConfig = SheetConfig & EditorSheetConfigExtras;
type ShiftedSheet = Sheet & { filter?: Record<string, FilterEntry> };

// The book the old state shows. A state the book cannot hold, such as two sheets whose names differ only in case,
// throws as an unreadable snapshot does.
export function bookOf(sheets: readonly ShiftedSheet[]): Book {
    const book = new Workbook(bookContentOf(sheets));
    return cellsOf(book, book.engine);
}

// The old state's sheets, in any order: the book lists them by their `order`, ties in the order given.
export function bookContentOf(sheets: readonly ShiftedSheet[]): BookContent {
    const findSheet = sheetFinder(sheets);
    const tabs = sheets.toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0));
    // A comment is one record on one cell, so a card an old paste or Duplicate left on several cells sits on the first
    // of them, by tab order, row and column: a sheet keeps its card over its copy.
    const comments = new Map<string, Record<string, Records['comment']>>();
    const placed = new Set<string>();
    for (const sheet of tabs) {
        const own: Record<string, Records['comment']> = {};
        comments.set(sheet.id, own);
        const data = sheet.data ?? [];
        for (let row = 0; row < data.length; row += 1) {
            for (const [column, cell] of rowAt(data, row).entries()) {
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
    const content = tabs.map((sheet): ListedSheet => {
        order = generateKeyBetween(order, null);
        const config: ExtendedSheetConfig = sheet.config ?? {};
        const data = sheet.data ?? [];
        const columnCount = rowAt(data, 0).length;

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
            const stored = rowAt(data, row);
            const width = Math.min(stored.length, columnCount);
            for (let column = 0; column < width; column += 1) if (stored[column]) (placed[column] ??= []).push(row);
            for (const column of borders.get(row)?.keys() ?? []) (placed[column] ??= []).push(row);
        }
        const cells: Placed<ListedCell>[] = [];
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
                const cell = rowAt(data, row)[column] ?? null;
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
                const record: ListedCell = {};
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
                // A peer's old op can store any `f`, and the old engine reads only text. One too long to store goes.
                const stored = typeof f === 'string' && f ? storedText(f, row, column, findSheet) : undefined;
                if (typeof stored === 'string') record.f = stored;
                // An error is a formula's error result or a value the old state marks as one: a text `#N/A` is text.
                if (typeof v === 'string' && (record.f || ct?.t === 'e') && ERROR_LITERALS.includes(v)) record.e = 1;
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
        const [top, left, bottom, right] =
            (isRecord(range) && Array.isArray(range.row) && Array.isArray(range.column) && rectOf(range)) || [];
        if (
            isLine(top, GRID_ROWS) &&
            isLine(bottom, GRID_ROWS) &&
            isLine(left, GRID_COLUMNS) &&
            isLine(right, GRID_COLUMNS) &&
            top <= bottom &&
            left <= right
        ) {
            filter[sheet.id] = { rect: [top, left, bottom, right] };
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
    return bookFrom({ g: 0, now: 0, seed: 0, computed: true, sheets: content });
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

function isSize(size: unknown): size is number {
    return typeof size === 'number' && Number.isFinite(size) && size > 0;
}

// A row of the old matrix. A peer's added sheet or matrix may hold a null row, which the replay keeps as a tab does,
// and a whole matrix it writes is checked to be a list, not each row: a row that is no list holds no cell.
function rowAt(data: NonNullable<ShiftedSheet['data']>, row: number): readonly (Cell | null)[] {
    const cells = data[row];
    return Array.isArray(cells) ? cells : [];
}

// A map of the old state, which a peer can store as any value: one that is no object holds nothing.
function mapOf<T>(map: Record<string, T> | undefined): Record<string, T> {
    return isRecord(map) ? map : {};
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
