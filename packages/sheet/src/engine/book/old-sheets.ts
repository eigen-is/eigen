// The bridge of step R: today's sheets, as the editor's context holds them, as the content a workbook loads, so the
// editor holds a real book that shows what the old state shows while the old writers keep writing the old state. Every
// value is the old engine's, so the content says it is computed. The context rebuilds its book through this whenever
// its sheets change. It dies at S1, with the old state.

import { sheetFinder, storedText } from '@workspace/formula/text';
import { isRecord } from '@workspace/lib/guards';
import { freezesColumns, freezesRows, parseCellKey } from '@workspace/lib/sheets';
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
                for (const card of cell?.commentCardIds ?? []) {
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
        const free = used.has(`${type} ${id}`) ? `${scope}/${id}` : id;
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
            const rowCount = data.length;
            const columnCount = data[0]?.length ?? 0;

            // By place in the matrix, row by row: a border stored past the matrix shows nowhere.
            const borders = new Map<number, CellBorderSides>();
            for (const [key, sides] of Object.entries(config.borderInfo ?? {})) {
                const [row, column] = parseCellKey(key);
                if (row < rowCount && column >= 0 && column < columnCount)
                    borders.set(row * columnCount + column, sides);
            }
            const cells: Placed<CellRecord>[] = [];
            const looks: CellAttrs[] = [];
            const lookIds = new Map<string, number>();
            const bands: number[] = [];
            for (let column = 0; column < columnCount; column += 1) {
                const runs: number[] = [];
                let last = 0;
                for (let row = 0; row < rowCount; row += 1) {
                    // A null row, as the comments' walk meets, or a short one holds no cell here.
                    const cell = data[row]?.[column] ?? null;
                    const look = lookOf(cell, borders.get(row * columnCount + column));
                    let id = 0;
                    if (look) {
                        const key = JSON.stringify(look);
                        id = lookIds.get(key) ?? looks.push(look);
                        lookIds.set(key, id);
                    }
                    if (id !== last) runs.push(row, id);
                    last = id;
                    if (!cell) continue;
                    const record = recordOf(cell, row, column, findSheet);
                    if (record) cells.push([row, column, record]);
                }
                if (last !== 0) runs.push(rowCount, 0);
                bands.push(column, runs.length / 2, ...runs);
            }
            bands.push(columnCount, 0);

            const fields: SheetFields = { name: sheet.name, order };
            if (sheet.hide === 1) fields.hide = 1;
            if (sheet.color) fields.color = sheet.color;
            if (sheet.showGridLines === 0 || sheet.showGridLines === false) fields.grid = 0;
            if (sheet.defaultRowHeight !== undefined) fields.defaultRowHeight = sheet.defaultRowHeight;
            if (sheet.defaultColWidth !== undefined) fields.defaultColWidth = sheet.defaultColWidth;
            const focus = sheet.frozen?.range ?? { row_focus: 0, column_focus: 0 };
            if (freezesRows(sheet.frozen)) fields.frozenRows = Math.max(focus.row_focus, 0) + 1;
            if (freezesColumns(sheet.frozen)) fields.frozenColumns = Math.max(focus.column_focus, 0) + 1;

            const merge: Record<string, Records['merge']> = {};
            for (const [key, { r, c, rs, cs }] of Object.entries(config.merge ?? {})) {
                merge[`${sheet.id}/${key}`] = { rect: [r, c, r + rs - 1, c + cs - 1] };
            }
            const filter: Record<string, Records['filter']> = {};
            const filterColumn: Record<string, Records['filterColumn']> = {};
            if (sheet.filterRange) {
                filter[sheet.id] = { rect: rectOf(sheet.filterRange) };
                for (const [key, entry] of Object.entries(sheet.filter ?? {})) {
                    const { byCondition } = entry;
                    filterColumn[`${sheet.id}/${key}`] = {
                        filter: sheet.id,
                        column: entry.cindex,
                        ...(byCondition && {
                            condition: { name: byCondition.conditionName, values: byCondition.values },
                        }),
                        rows: Object.keys(entry.rowhidden ?? {}).map((row): Span => [Number(row), Number(row)]),
                    };
                }
            }
            // A rule's id is scoped on every sheet, so a tab move or a sheet in front renames none. A sheet id holds no
            // slash, so the old id is what follows the first one.
            const conditionalFormat: Record<string, Records['conditionalFormat']> = {};
            for (const [id, rule] of Object.entries(sheet.conditionalFormats ?? {})) {
                const ranges = rule.ranges.map(rectOf);
                conditionalFormat[`${sheet.id}/${id}`] =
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
                validation[`${sheet.id}/${id}`] = { ranges: ranges.map(rectOf), order: at, rule };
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
                rows: linesOf(config.rowlen, config.customHeight, config.rowhidden),
                columns: linesOf(config.columnlen, config.customWidth, config.colhidden),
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

// The look a cell wears, its border sides among its keys, or undefined for the plain look. A flag stored as 0 is off.
function lookOf(cell: Cell | null, sides: CellBorderSides | undefined): CellAttrs | undefined {
    const look: CellAttrs = { ...runStyleOf(cell ?? {}) };
    if (cell) {
        if (cell.ct?.fa != null) look.fa = cell.ct.fa;
        if (cell.ht != null) look.ht = cell.ht;
        if (cell.vt != null) look.vt = cell.vt;
        if (cell.tb != null) look.tb = cell.tb;
        if (cell.bg != null) look.bg = cell.bg;
        if (cell.rt != null) look.rt = cell.rt;
    }
    if (sides?.t) look.bdt = sides.t;
    if (sides?.b) look.bdb = sides.b;
    if (sides?.l) look.bdl = sides.l;
    if (sides?.r) look.bdr = sides.r;
    if (sides?.s) look.bdd = sides.s;
    return Object.keys(look).length > 0 ? look : undefined;
}

function runStyleOf(style: Cell | InlineStringSegment): Omit<Run, 'v'> {
    const run: Omit<Run, 'v'> = {};
    if (style.bl) run.bl = 1;
    if (style.it) run.it = 1;
    if (style.ff != null) run.ff = style.ff;
    if (style.fs != null) run.fs = style.fs;
    if (style.fc != null) run.fc = style.fc;
    if (style.cl) run.cl = 1;
    if (style.un) run.un = 1;
    return run;
}

// What a cell holds as the book keeps it, or undefined for a cell that holds only a look: a rich cell's runs in place
// of its value, an error's text as an error, a formula in the engine's stored text beside the old engine's value.
function recordOf(
    cell: Cell,
    row: number,
    column: number,
    findSheet: (name: string) => { readonly id: string } | undefined,
): CellRecord | undefined {
    const record: CellRecord = {};
    const { v, f, ct, link, qp } = cell;
    if (ct?.t === 'inlineStr' && ct.s?.length) {
        record.s = ct.s.map((segment) => ({ ...runStyleOf(segment), v: segment.v ?? '' }));
    } else if (v != null) {
        record.v = v;
        if (typeof v === 'string' && !qp && valueIsError(v)) record.e = 1;
    }
    // A peer's old op can store any `f`, and the old engine reads only text.
    if (typeof f === 'string' && f) record.f = storedText(f, row, column, findSheet);
    if (link) record.link = link;
    if (qp) record.qp = 1;
    return Object.keys(record).length > 0 ? record : undefined;
}

function rectOf({ row, column }: SingleRange): Rect {
    return [row[0], column[0], row[1], column[1]];
}

// A line's keys from the old maps by line: a size of 0 is the default, and a hidden line is one with any entry.
function linesOf(
    sizes: Record<string, number> | undefined,
    custom: Record<string, number> | undefined,
    hidden: Record<string, number> | undefined,
): SheetContent['rows'] {
    const lines = new Map<number, LineAttrs>();
    const at = (key: string) => {
        const line = Number(key);
        const attrs = lines.get(line) ?? {};
        lines.set(line, attrs);
        return attrs;
    };
    for (const [key, size] of Object.entries(sizes ?? {})) if (size) at(key).size = size;
    for (const [key, set] of Object.entries(custom ?? {})) if (set) at(key).custom = 1;
    for (const [key, set] of Object.entries(hidden ?? {})) if (set != null) at(key).hidden = 1;
    return [...lines].sort(([a], [b]) => a - b).map(([line, attrs]) => [[line, line], attrs]);
}
