// The model the workbook's appliers are held to: a workbook as plain data, a cell at a time, with no engine, no bands
// and no runs. Content is a map of cells, looks are a plain grid, line keys a map of lines and records a map per type.
// `modelAfter` applies a batch of ops of every kind the slow, obvious way, and `expectReads` holds a real workbook to
// it. Formula texts are the engine's own spelling, as the batches of these tests write them, bound where they enter as
// the engine binds them. A computed value is not modelled, only a given one: the model says what a cell holds, the
// engine what it computes.

import { expect } from 'bun:test';
import type { FormulaNode, Move } from '@workspace/formula/text';
import {
    bindSheet,
    ERROR_LITERALS,
    findSheetByName,
    GRID_COLUMNS,
    GRID_ROWS,
    NodeKind,
    parseStored,
    repointSheet,
    SheetKind,
    sheetEdit,
    sheetNameKey,
    storedKey,
    transformLines,
    transformMove,
} from '@workspace/formula/text';
import { exceedsChartSpecBytes } from '@workspace/lib/charts';
import { compareRules, MAX_RULE_RANGES, rangesAfter } from '@workspace/lib/sheets';
import type {
    Batch,
    CellAttrs,
    CellContent,
    FieldsOf,
    FormatOp,
    InputContent,
    InputOp,
    LineAttrs,
    LinesOp,
    MoveOp,
    Op,
    Placed,
    RecordOp,
    Records,
    RecordType,
    Rect,
    ReorderOp,
    Run,
    SheetContent,
    SheetFields,
    SheetOp,
    SheetRef,
    Span,
} from '@workspace/lib/sheets/ops';
import { LOOK_KEYS } from '@workspace/lib/sheets/ops';
import { outsideOf } from '@workspace/lib/sheets/rect';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { MAX_SHEET_NAME_LENGTH } from '@workspace/lib/sheets/sheet-name';
import type { ListedCell, ListedSheet } from '@workspace/lib/test/sheet-runs';
import { addedSheets, bookFrom, listedBook } from '@workspace/lib/test/sheet-runs';
import type { Workbook } from '../../../engine/book/workbook';
import { mapChartRefs } from '../../../engine/chart-data';
import type { Book } from './book-fixtures';
import { LooksGrid } from './looks-grid';

type Kind = Exclude<RecordType, 'sheet'>;
type ChangedKind = Exclude<Kind, 'conditionalFormat'>;
type RecordMaps = { readonly [T in Kind]: Map<string, Records[T]> };
type Named = { readonly id: string; readonly name: string };

export type ModelSheet = {
    readonly id: string;
    fields: SheetFields;
    // By `row,column`. A cell's content is replaced, never changed in place. A formula holds `f`, and a value only
    // when it is one this build cannot evaluate and its value was given.
    cells: Map<string, CellContent>;
    // Ids of `Model.looks`.
    looks: LooksGrid;
    rows: Map<number, LineAttrs>;
    columns: Map<number, LineAttrs>;
    records: RecordMaps;
};

// `looks[0]` is the plain look, and equal looks share an id.
export type Model = { g: number; now: number; seed: number; looks: CellAttrs[]; sheets: Map<string, ModelSheet> };

const RUN_KEYS = ['bl', 'it', 'ff', 'fs', 'fc', 'cl', 'un'] as const;
const REF_VALUE = ERROR_LITERALS.indexOf('#REF!') + 1;
const LAST_ROW = GRID_ROWS - 1;
const LAST_COLUMN = GRID_COLUMNS - 1;

export function modelOf(content: Book): Model {
    const model: Model = { g: content.g, now: content.now, seed: content.seed, looks: [{}], sheets: new Map() };
    const sheets = content.sheets.map(({ id, fields }) => ({ id, name: fields.name }));
    for (const sheet of listedBook(content).sheets) model.sheets.set(sheet.id, sheetOf(model, sheet, sheets));
    return model;
}

// The model after a batch, or the key of the refusal that leaves the model as it is. A too long stored key and a
// chart past its size bound are foreseen; the weigh of the limits, such as too many records or sheets, is not.
export function modelAfter(model: Model, batch: Pick<Batch, 'now' | 'seed' | 'ops'>): Model | RefusalKey {
    const next: Model = { ...model, looks: [...model.looks], sheets: new Map() };
    for (const [id, sheet] of model.sheets) {
        next.sheets.set(id, {
            ...sheet,
            cells: new Map(sheet.cells),
            looks: sheet.looks.clone(),
            rows: new Map(sheet.rows),
            columns: new Map(sheet.columns),
            records: mapsOf(listed(sheet.records)),
        });
    }
    for (const op of batch.ops) {
        const refusal = applyOne(next, op);
        if (refusal) return refusal;
    }
    next.now = batch.now;
    next.seed = batch.seed;
    return next;
}

// The model as a snapshot holds it, in the one form a workbook walks back to: computed when it holds no formula
// but those this build cannot evaluate, as the model computes none.
export function contentOfModel(model: Model): Book {
    const sheets = [...model.sheets.values()].sort((a, b) => compareRules(a.fields.order, a.id, b.fields.order, b.id));
    return bookFrom({
        g: model.g,
        now: model.now,
        seed: model.seed,
        computed: !sheets.some(({ cells }) => [...cells.values()].some(({ f }) => f !== undefined && !isKept(f))),
        sheets: sheets.map((sheet) => {
            const cells = [...sheet.cells].map(([place, cell]): Placed<ListedCell> => [...placeOf(place), cell]);
            cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
            sheet.looks.tidy();
            const flat = sheet.looks.flat(true);
            const looks: CellAttrs[] = [];
            const indexes = new Map([[0, 0]]);
            const bands: number[] = [];
            for (let at = 0; at < flat.length; at += 2 + 2 * flat[at + 1]) {
                bands.push(flat[at], flat[at + 1]);
                for (let i = at + 2; i < at + 2 + 2 * flat[at + 1]; i += 2) {
                    if (!indexes.has(flat[i + 1])) indexes.set(flat[i + 1], looks.push(model.looks[flat[i + 1]]));
                    bands.push(flat[i], indexes.get(flat[i + 1]) ?? 0);
                }
            }
            return {
                id: sheet.id,
                fields: sheet.fields,
                cells,
                looks,
                bands,
                rows: lineRuns(sheet.rows),
                columns: lineRuns(sheet.columns),
                records: listed(sheet.records),
            };
        }),
    });
}

// Every place of the workbook reads as the model does: content, look, line keys, records, fields, tab order and the
// clock. A formula's value is the engine's, so it is left out on the workbook's side, but for a given one, which
// reads as given once every formula is computed.
export function expectReads(book: Workbook, model: Model): void {
    book.engine.recalc();
    const content = listedBook(book.content());
    const read = {
        ...content,
        sheets: content.sheets.map((sheet) => ({
            ...sheet,
            cells: sheet.cells.map(([row, column, cell]): Placed<ListedCell> => [row, column, held(cell)]),
        })),
    };
    const expected = listedBook(contentOfModel(model));
    expect(read).toEqual({ ...expected, computed: true });
}

// A sheet as it enters, its formulas bound to `sheets`.
function sheetOf(model: Model, content: ListedSheet, sheets: readonly Named[]): ModelSheet {
    const sheet: ModelSheet = {
        id: content.id,
        fields: content.fields,
        cells: new Map(),
        looks: new LooksGrid(),
        rows: new Map(),
        columns: new Map(),
        records: mapsOf(content.records),
    };
    for (const [row, column, { spill: _, ...cell }] of content.cells) {
        sheet.cells.set(key(row, column), entering(cell, sheets));
    }
    const named = [0, ...content.looks.map((look) => lookId(model, look))];
    const { bands } = content;
    for (let at = 0; at < bands.length; at += 2 + 2 * bands[at + 1]) {
        // A band runs to the grid's last column and a run to its last row: the next one writes over the rest.
        sheet.looks.format([0, bands[at], LAST_ROW, LAST_COLUMN], () => 0);
        for (let i = at + 2; i < at + 2 + 2 * bands[at + 1]; i += 2) {
            sheet.looks.format([bands[i], bands[at], LAST_ROW, LAST_COLUMN], () => named[bands[i + 1]]);
        }
    }
    for (const [lines, runs] of [
        [sheet.rows, content.rows],
        [sheet.columns, content.columns],
    ] as const) {
        for (const [[first, last], attrs] of runs) {
            for (let line = first; line <= last; line += 1) setLine(lines, line, attrs);
        }
    }
    return sheet;
}

function mapsOf(records: SheetContent['records']): RecordMaps {
    return {
        merge: new Map(Object.entries(records.merge ?? {})),
        filter: new Map(Object.entries(records.filter ?? {})),
        filterColumn: new Map(Object.entries(records.filterColumn ?? {})),
        comment: new Map(Object.entries(records.comment ?? {})),
        conditionalFormat: new Map(Object.entries(records.conditionalFormat ?? {})),
        validation: new Map(Object.entries(records.validation ?? {})),
        image: new Map(Object.entries(records.image ?? {})),
        chart: new Map(Object.entries(records.chart ?? {})),
    };
}

// The records by type and by id in order, a type with no record left undefined.
function listed(maps: RecordMaps): SheetContent['records'] {
    const byId = <R>(records: ReadonlyMap<string, R>) =>
        records.size === 0 ? undefined : Object.fromEntries([...records].sort(([a], [b]) => (a < b ? -1 : 1)));
    return {
        merge: byId(maps.merge),
        filter: byId(maps.filter),
        filterColumn: byId(maps.filterColumn),
        comment: byId(maps.comment),
        conditionalFormat: byId(maps.conditionalFormat),
        validation: byId(maps.validation),
        image: byId(maps.image),
        chart: byId(maps.chart),
    };
}

// What a cell holds: a value beside a formula is the engine's to compute, but for a formula this build cannot
// evaluate, which keeps the value it was given, and holds #REF! given none.
function held(cell: CellContent): CellContent {
    if (cell.f === undefined) return cell;
    const { v, e, ...rest } = cell;
    if (!isKept(cell.f)) return rest;
    return v === undefined ? { ...rest, v: '#REF!', e: 1 } : cell;
}

function isKept(text: string): boolean {
    const tree = parseStored(text);
    const crosses = (node: FormulaNode): boolean =>
        node.sheetKind === SheetKind.External || node.sheetKind === SheetKind.Span || node.children.some(crosses);
    return !('reason' in tree) && crosses(tree);
}

// A cell as the engine holds it once it enters: a formula typed with the name of a held sheet is bound to it, or
// holds #REF! in its place where the bound text is too long to store.
function entering(cell: CellContent, sheets: readonly Named[]): CellContent {
    if (cell.f === undefined) return cell;
    const tree = parseStored(cell.f);
    if ('reason' in tree) return held(cell);
    const bound = sheets.reduce((at, { id, name }) => bindSheet(at, name, id), tree);
    if (bound === tree) return held(cell);
    const key = storedKey(bound);
    const text = typeof key === 'string' ? key : storedKey(withoutNames(tree, sheets));
    return held({ ...cell, f: typeof text === 'string' ? text : cell.f });
}

// #REF! in place of every reference typed with the name of one of `sheets`.
function withoutNames(node: FormulaNode, sheets: readonly Named[]): FormulaNode {
    if (node.children.length > 0) {
        return { ...node, children: node.children.map((child) => withoutNames(child, sheets)) };
    }
    if (node.sheetKind !== SheetKind.Name || !findSheetByName(sheets, node.sheet)) return node;
    return {
        ...node,
        kind: NodeKind.Error,
        op: 0,
        value: REF_VALUE,
        text: '',
        sheetKind: SheetKind.Host,
        sheet: '',
        row: 0,
        column: 0,
        row2: 0,
        column2: 0,
        flags: 0,
    };
}

function namedOf(model: Model): Named[] {
    return [...model.sheets.values()].map(({ id, fields }) => ({ id, name: fields.name }));
}

function key(row: number, column: number): string {
    return `${row},${column}`;
}

function placeOf(place: string): [row: number, column: number] {
    const [row, column] = place.split(',').map(Number);
    return [row, column];
}

// A border side is one look whatever the order its keys come in, as a decoded snapshot sorts them.
function lookKey(look: CellAttrs): string {
    return JSON.stringify(
        LOOK_KEYS.map((name) => {
            const value = look[name];
            return typeof value === 'object' ? [value.style, value.color] : (value ?? null);
        }),
    );
}

function lookId(model: Model, look: CellAttrs): number {
    const wanted = lookKey(look);
    const found = model.looks.findIndex((other) => lookKey(other) === wanted);
    return found < 0 ? model.looks.push(look) - 1 : found;
}

function setLine(lines: Map<number, LineAttrs>, line: number, attrs: LineAttrs): void {
    if (attrs.size === undefined && attrs.custom === undefined && attrs.hidden === undefined) lines.delete(line);
    else lines.set(line, attrs);
}

function lineRuns(lines: ReadonlyMap<number, LineAttrs>): [Span, LineAttrs][] {
    const runs: [[number, number], LineAttrs][] = [];
    for (const [line, attrs] of [...lines].sort(([a], [b]) => a - b)) {
        const end = runs.at(-1);
        const same =
            end !== undefined &&
            end[0][1] + 1 === line &&
            end[1].size === attrs.size &&
            end[1].custom === attrs.custom &&
            end[1].hidden === attrs.hidden;
        if (same) end[0][1] = line;
        else runs.push([[line, line], attrs]);
    }
    return runs;
}

function withFields<R extends object>(record: R, set: FieldsOf<R>): R {
    const next = { ...record };
    for (const name in set) {
        const value = set[name];
        if (value === null) delete next[name];
        else if (value !== undefined) next[name] = value;
    }
    return next;
}

function meets(a: Rect, b: Rect): boolean {
    return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

function within(inner: Rect, outer: Rect): boolean {
    return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

function inside(row: number, column: number, rect: Rect): boolean {
    return within([row, column, row, column], rect);
}

function applyOne(model: Model, op: Op): RefusalKey | null {
    switch (op.kind) {
        case 'input':
            return applyInput(model, op);
        case 'format':
            return applyFormat(model, op);
        case 'record':
            return applyRecord(model, op);
        case 'lines':
            return applyLines(model, op);
        case 'move':
            return applyMove(model, op);
        case 'reorder':
            return applyReorder(model, op);
        case 'sheet':
            return applySheet(model, op);
    }
}

// Each cell of the rectangle takes what the cell its line comes from held, and the look it wore but for the borders,
// which stay with the place; a comment goes with its cell. A merge the rectangle touches refuses it.
function applyReorder(model: Model, { sheet: id, rect, rows, order }: ReorderOp): RefusalKey | null {
    const sheet = model.sheets.get(id);
    if (!sheet) return null;
    if ([...sheet.records.merge.values()].some((merge) => meets(merge.rect, rect))) return 'merge-cut';
    const [top, left, bottom, right] = rect;
    const from = (row: number, column: number): [number, number] =>
        rows ? [top + order[row - top], column] : [row, left + order[column - left]];
    const cells = new Map(sheet.cells);
    const looks = sheet.looks.clone();
    for (let row = top; row <= bottom; row += 1) {
        for (let column = left; column <= right; column += 1) {
            const [r, c] = from(row, column);
            const cell = cells.get(key(r, c));
            if (cell) sheet.cells.set(key(row, column), cell);
            else sheet.cells.delete(key(row, column));
            const kept = model.looks[looks.look(row, column)];
            const look: CellAttrs = { ...model.looks[looks.look(r, c)] };
            for (const name of ['bdt', 'bdb', 'bdl', 'bdr', 'bdd'] as const) {
                if (kept[name] === undefined) delete look[name];
                else look[name] = kept[name];
            }
            const worn = lookId(model, look);
            sheet.looks.format([row, column, row, column], () => worn);
        }
    }
    for (const [comment, { row, column }] of sheet.records.comment) {
        if (!inside(row, column, rect)) continue;
        const at = rows ? order.indexOf(row - top) : order.indexOf(column - left);
        sheet.records.comment.set(comment, rows ? { row: top + at, column } : { row, column: left + at });
    }
    return null;
}

// An op on a sheet the workbook does not hold is skipped alone, whatever its kind.
function applyInput(model: Model, op: InputOp): null {
    const sheet = model.sheets.get(op.sheet);
    if (!sheet) return null;
    const named = namedOf(model);
    const { texts = [] } = op;
    const authored = ({ f, ...rest }: InputContent): CellContent => (f === undefined ? rest : { ...rest, f: texts[f] });
    const put = (row: number, column: number, content: CellContent | null) => {
        if (content === null) sheet.cells.delete(key(row, column));
        else sheet.cells.set(key(row, column), content);
    };
    // The runs share no cell, so those that clear are read off the cells held before the others write: a run of null
    // may be a whole column, and nearly all of it empty.
    const cleared = (op.runs ?? []).flatMap(([rect, content]) => (content === null ? [rect] : []));
    for (const place of cleared.length > 0 ? sheet.cells.keys() : []) {
        const [row, column] = placeOf(place);
        if (cleared.some((rect) => inside(row, column, rect))) sheet.cells.delete(place);
    }
    for (const [[top, left, bottom, right], content] of op.runs ?? []) {
        if (content === null) continue;
        const cell = entering(authored(content), named);
        for (let row = top; row <= bottom; row += 1) {
            for (let column = left; column <= right; column += 1) put(row, column, cell);
        }
    }
    // A listed cell inside a run lands after it, so the cell wins.
    for (const [row, column, content] of op.cells ?? []) {
        put(row, column, content && entering(authored(content), named));
    }
    return null;
}

function applyFormat(model: Model, op: FormatOp): null {
    const sheet = model.sheets.get(op.sheet);
    if (!sheet) return null;
    if ('lines' in op) {
        const lines = op.lines === 'rows' ? sheet.rows : sheet.columns;
        for (const [first, last] of op.spans) {
            for (let line = first; line <= last; line += 1) {
                const attrs = { ...lines.get(line), ...op.set };
                for (const name of op.clear ?? []) delete attrs[name];
                setLine(lines, line, attrs);
            }
        }
        return null;
    }
    const { link, ...set } = op.set ?? {};
    const clear = op.clear ?? [];
    for (const rect of op.ranges) {
        sheet.looks.format(rect, (id) => {
            const look = { ...model.looks[id], ...set };
            for (const name of clear) if (name !== 'link') delete look[name];
            return lookId(model, look);
        });
    }
    // A run-style key is also set or cleared on every run of a rich cell.
    for (const [place, cell] of sheet.cells) {
        if (!cell.s || !op.ranges.some((rect) => inside(...placeOf(place), rect))) continue;
        const runs = cell.s.map((run): Run => {
            const next = { ...run };
            for (const name of RUN_KEYS) {
                if (name in set) Object.assign(next, { [name]: set[name] });
                else if (clear.includes(name)) delete next[name];
            }
            return next;
        });
        sheet.cells.set(place, { ...cell, s: runs });
    }
    if (link === undefined && !clear.includes('link')) return null;
    for (const [top, left, bottom, right] of op.ranges) {
        for (let row = top; row <= bottom; row += 1) {
            for (let column = left; column <= right; column += 1) {
                const { link: _, ...rest } = sheet.cells.get(key(row, column)) ?? {};
                const cell = link ? { ...rest, link } : rest;
                if (Object.keys(cell).length === 0) sheet.cells.delete(key(row, column));
                else sheet.cells.set(key(row, column), cell);
            }
        }
    }
    return null;
}

function applyRecord(model: Model, op: RecordOp): RefusalKey | null {
    const sheet = model.sheets.get(op.sheet);
    if (!sheet) return null;
    // A record's id is unique in the book among the records of its type, so a make under one another sheet holds is
    // refused, whatever else the make would meet.
    if (op.whole && [...model.sheets.values()].some((other) => other !== sheet && other.records[op.type].has(op.id))) {
        return 'id-in-use';
    }
    if (op.type === 'sheet') {
        const { name, hide } = op.set;
        const others = [...model.sheets.values()].filter((other) => other !== sheet);
        if (hide === 1 && !sheet.fields.hide && others.every((other) => other.fields.hide)) return 'last-sheet';
        if (name && name !== sheet.fields.name) {
            // A rename to a name another sheet has is skipped alone, with every other field the op sets.
            if (others.some((other) => sheetNameKey(other.fields.name) === sheetNameKey(name))) return null;
            const refusal = rewrite(model.sheets.values(), (tree) => bindSheet(tree, name, sheet.id));
            if (refusal) return refusal;
        }
        sheet.fields = withFields(sheet.fields, op.set);
        return null;
    }
    const overlaps = (rect: Rect) =>
        [...sheet.records.merge].some(([id, merge]) => id !== op.id && meets(merge.rect, rect));
    if (op.whole) {
        if (op.type === 'merge' && overlaps(op.set.rect)) return 'merge-overlap';
        if (op.type === 'filterColumn') {
            const { filter, column } = op.set;
            if (!sheet.records.filter.has(filter)) return null;
            // A column holds one record: a new one takes the place of another on its filter and column.
            for (const [id, other] of sheet.records.filterColumn) {
                if (other.filter === filter && other.column === column) sheet.records.filterColumn.delete(id);
            }
        }
        // A new filter takes the place of the live one, whose columns go with it.
        if (op.type === 'filter') for (const id of [...sheet.records.filter.keys()]) removeFilter(sheet, id);
        return put(sheet, op.type, op.id, op.set);
    }
    if (!op.set) {
        if (op.type === 'filter') removeFilter(sheet, op.id);
        return put(sheet, op.type, op.id, undefined);
    }
    return change(sheet, op.type, op.id, op.set, overlaps);
}

function put<T extends Kind>(sheet: ModelSheet, type: T, id: string, record: Records[T] | undefined): null {
    if (record === undefined) sheet.records[type].delete(id);
    else sheet.records[type].set(id, record);
    return null;
}

// A change of a record that is gone is skipped alone, as is a filter column moved to a filter that is not there. A
// chart change is refused when the chart it makes is past its size bound.
function change<T extends ChangedKind>(
    sheet: ModelSheet,
    type: T,
    id: string,
    set: FieldsOf<Records[T]>,
    overlaps: (rect: Rect) => boolean,
): RefusalKey | null {
    const old = sheet.records[type].get(id);
    if (old === undefined) return null;
    const next = withFields(old, set);
    if ('rect' in next && type === 'merge' && overlaps(next.rect)) return 'merge-overlap';
    if ('filter' in next && !sheet.records.filter.has(next.filter)) return null;
    if (type === 'chart' && exceedsChartSpecBytes(next)) return 'key-too-long';
    return put(sheet, type, id, next);
}

function removeFilter(sheet: ModelSheet, id: string): void {
    if (!sheet.records.filter.delete(id)) return;
    for (const [columnId, column] of sheet.records.filterColumn) {
        if (column.filter === id) sheet.records.filterColumn.delete(columnId);
    }
}

// Every formula of the sheets through `through`, each at its own cell: the refusal when a text grows past what a
// cell stores, with the sheets left half written, which the caller throws away.
function rewrite(
    sheets: Iterable<ModelSheet>,
    through: (tree: FormulaNode, sheet: ModelSheet, row: number, column: number) => FormulaNode | null,
): RefusalKey | null {
    for (const sheet of sheets) {
        for (const [place, cell] of sheet.cells) {
            const tree = cell.f === undefined ? null : parseStored(cell.f);
            // Text that does not parse is kept as it is.
            if (!tree || 'reason' in tree) continue;
            const next = through(tree, sheet, ...placeOf(place));
            if (!next || next === tree) continue;
            const text = storedKey(next);
            if (typeof text !== 'string') return 'key-too-long';
            sheet.cells.set(place, { ...cell, f: text });
        }
    }
    return null;
}

// Where a line stands after the edit, or -1 for a deleted one.
function lineAfter({ insert, index, count }: OneSpan, line: number): number {
    if (line < index) return line;
    if (insert) return line + count;
    return line < index + count ? -1 : line - count;
}

// The lines `start` to `end` after the edit, or null when none is left, worked out line by line: the first and the
// last of them that the edit leaves, where they stand after it, so an insert between them grows the span. With `open`,
// an end on the axis's last line stays there: the lines that enter there join the span. An insert cuts the span at
// the grid's end, and one that pushes all of it off leaves none.
function spanAfter(op: OneSpan, start: number, end: number, open: boolean): [number, number] | null {
    const last = op.rows ? LAST_ROW : LAST_COLUMN;
    const first = lineAfter(op, start) < 0 ? op.index + op.count : start;
    const final = lineAfter(op, end) < 0 ? op.index - 1 : end;
    if (first > final || lineAfter(op, first) > last) return null;
    return [lineAfter(op, first), open && end === last ? last : Math.min(lineAfter(op, final), last)];
}

// A rule's or a chart's range over the whole axis, Excel's `A:A`, names the axis rather than lines, so it stays whole.
function rangeAfter(op: OneSpan, start: number, end: number): [number, number] | null {
    const whole = start === 0 && end === (op.rows ? LAST_ROW : LAST_COLUMN);
    return whole ? [start, end] : spanAfter(op, start, end, true);
}

// One span of lines as an op of its own: `like` is the line the new lines look like, none for plain.
type OneSpan = { sheet: string; rows: boolean; insert: boolean; index: number; count: number; like?: number };

// A lines op is its spans one by one, each as the model has always applied one: deleted from the last, inserted from
// the first. So the workbook, which takes all the spans at once, is held to the sequence.
function applyLines(model: Model, op: LinesOp): RefusalKey | null {
    const { sheet, rows, insert, spans, like } = op;
    const hosts = hostsOf(model, op);
    for (const [index, last] of insert ? spans : spans.toReversed()) {
        const beside = like === undefined ? undefined : like === 'after' || index === 0 ? index : index - 1;
        const refusal = applySpan(model, { sheet, rows, insert, index, count: last - index + 1, like: beside }, hosts);
        if (refusal) return refusal;
    }
    return null;
}

// The line each rule of the edited sheet reads its formula at, by id: the top left of the first range the whole op
// leaves, on its first line that stays. Each span reads it there, so no span reads it at a line a later span deletes.
// A rule the op takes whole has none.
function hostsOf(model: Model, { sheet, rows, insert, spans }: LinesOp): Map<string, number> {
    const hosts = new Map<string, number>();
    const last = rows ? LAST_ROW : LAST_COLUMN;
    // The spans are ascending and never touch, so one pass steps past every one that holds the line.
    const keptFrom = (line: number) =>
        insert ? line : spans.reduce((at, [first, end]) => (at >= first && at <= end ? end + 1 : at), line);
    for (const [id, { ranges }] of model.sheets.get(sheet)?.records.conditionalFormat ?? []) {
        for (const [top, left, bottom, right] of ranges) {
            const [start, end] = rows ? [top, bottom] : [left, right];
            const host = keptFrom(start);
            if (host > end && !(start === 0 && end === last)) continue;
            hosts.set(id, host);
            break;
        }
    }
    return hosts;
}

function applySpan(model: Model, op: OneSpan, hosts: Map<string, number>): RefusalKey | null {
    const sheet = model.sheets.get(op.sheet);
    if (!sheet) return null;
    const { rows, insert, index, count } = op;
    const last = rows ? LAST_ROW : LAST_COLUMN;
    const lines = rows ? sheet.rows : sheet.columns;
    const along = ([top, left, bottom, right]: Rect): [number, number] => (rows ? [top, bottom] : [left, right]);
    if (insert) {
        // Every line the insert pushes off the grid's end must be empty: no content, no key, the look of the last
        // line that stays, no comment, no merge, and no range that starts or ends on it but an open one.
        const pushed = last + 1 - count;
        const offEnd = (start: number, end: number) => start >= pushed || (end >= pushed && end !== last);
        const rangeOff = (range: Rect) => offEnd(...along(range));
        const { merge, comment, filter, filterColumn, conditionalFormat, validation } = sheet.records;
        const blocked =
            [...sheet.cells.keys()].some((place) => placeOf(place)[rows ? 0 : 1] >= pushed) ||
            [...lines.keys()].some((line) => line >= pushed) ||
            sheet.looks.wouldPush(rows, count) ||
            [...merge.values()].some(({ rect }) => rect[rows ? 2 : 3] >= pushed) ||
            [...comment.values()].some(({ row, column }) => (rows ? row : column) >= pushed) ||
            [...filter.values()].some(({ rect }) => rangeOff(rect)) ||
            [...filterColumn.values()].some((column) =>
                rows ? column.rows.some(([start, end]) => offEnd(start, end)) : column.column >= pushed,
            ) ||
            [...conditionalFormat.values(), ...validation.values()].some(({ ranges }) => ranges.some(rangeOff));
        if (blocked) return 'grid-end';
    }
    const edit = sheetEdit({ insert, spans: [[index, index + count - 1]], sheet: op.sheet, rows });
    const refusal =
        rewrite(model.sheets.values(), (tree, host, row, column) =>
            host === sheet && lineAfter(op, rows ? row : column) < 0
                ? null
                : transformLines(tree, edit, host.id, rows ? row : column).tree,
        ) ?? linesOfRules(model, op, hosts);
    if (refusal) return refusal;

    const cells = new Map<string, CellContent>();
    for (const [place, cell] of sheet.cells) {
        const [row, column] = placeOf(place);
        const after = lineAfter(op, rows ? row : column);
        if (after >= 0) cells.set(rows ? key(after, column) : key(row, after), cell);
    }
    sheet.cells = cells;
    if (insert) sheet.looks.insert(rows, index, count, op.like ?? -1);
    else sheet.looks.delete(rows, index, count);
    const keys = [...lines];
    lines.clear();
    for (const [line, attrs] of keys) if (lineAfter(op, line) >= 0) lines.set(lineAfter(op, line), attrs);

    // An insert before the last frozen line freezes the new lines too, up to the grid's end; a delete takes the frozen
    // lines it deletes.
    const field = rows ? 'frozenRows' : 'frozenColumns';
    const frozen = sheet.fields[field] ?? 0;
    if (index < frozen) {
        const after = insert ? Math.min(frozen + count, last + 1) : frozen - Math.min(count, frozen - index);
        sheet.fields = withFields(sheet.fields, { [field]: after || null });
    }

    const ranges = (list: readonly Rect[]): Rect[] =>
        list.flatMap((range): Rect[] => {
            const [top, left, bottom, right] = range;
            const after = rangeAfter(op, ...along(range));
            if (!after) return [];
            return [rows ? [after[0], left, after[1], right] : [top, after[0], bottom, after[1]]];
        });
    const { records } = sheet;
    for (const [id, { rect }] of records.merge) {
        const [top, left, bottom, right] = rect;
        const after = spanAfter(op, rows ? top : left, rows ? bottom : right, false);
        const next: Rect | null =
            after && (rows ? [after[0], left, after[1], right] : [top, after[0], bottom, after[1]]);
        // A merge the edit cuts to one cell is a merge no more.
        const single = next && next[0] === next[2] && next[1] === next[3] && (top !== bottom || left !== right);
        put(sheet, 'merge', id, next && !single ? { rect: next } : undefined);
    }
    for (const [id, { rect }] of records.filter) {
        // The filter covers the lines of its rectangle, its first one on rows the header that holds its buttons, so a
        // delete of the header removes it; one that reaches the grid's end takes in the lines that enter there.
        const [top, left, bottom, right] = rect;
        const header = rows && lineAfter(op, top) < 0;
        const after = header ? null : spanAfter(op, ...along(rect), true);
        if (after)
            records.filter.set(id, {
                rect: rows ? [after[0], left, after[1], right] : [top, after[0], bottom, after[1]],
            });
        else removeFilter(sheet, id);
    }
    for (const [id, column] of records.filterColumn) {
        if (rows) {
            const spans = column.rows.flatMap(([start, end]) => {
                const after = spanAfter(op, start, end, true);
                return after ? [after] : [];
            });
            records.filterColumn.set(id, { ...column, rows: spans });
        } else if (lineAfter(op, column.column) < 0) records.filterColumn.delete(id);
        else records.filterColumn.set(id, { ...column, column: lineAfter(op, column.column) });
    }
    for (const [id, comment] of records.comment) {
        const after = lineAfter(op, rows ? comment.row : comment.column);
        put(
            sheet,
            'comment',
            id,
            after < 0 ? undefined : rows ? { ...comment, row: after } : { ...comment, column: after },
        );
    }
    for (const [id, validation] of records.validation) {
        const next = ranges(validation.ranges);
        put(sheet, 'validation', id, next.length > 0 ? { ...validation, ranges: next } : undefined);
    }
    for (const [id, rule] of records.conditionalFormat) {
        const next = ranges(rule.ranges);
        put(sheet, 'conditionalFormat', id, next.length > 0 ? { ...rule, ranges: next } : undefined);
    }
    // A chart on any sheet follows the lines it names on this one, and the edit is refused when that takes it past
    // its size bound.
    for (const other of model.sheets.values()) {
        for (const [id, chart] of other.records.chart) {
            const next = mapChartRefs(chart, (ref) => {
                if (ref.sheetId !== op.sheet) return ref;
                const after = rangeAfter(op, ...(rows ? ref.row : ref.column));
                if (!after) return null;
                return rows ? { ...ref, row: after } : { ...ref, column: after };
            });
            if (exceedsChartSpecBytes(next)) return 'key-too-long';
            other.records.chart.set(id, next);
        }
        // So does a drop-down's source, which is gone when the edit takes all its cells.
        for (const [id, validation] of other.records.validation) {
            const { rule } = validation;
            if (!('source' in rule) || rule.source?.sheet !== op.sheet) continue;
            const [rect] = ranges([rule.source.rect]);
            const source = rect ? { sheet: op.sheet, rect } : null;
            other.records.validation.set(id, { ...validation, rule: { ...rule, source } });
        }
        // And a cell's link, which is gone with its cells.
        relink(other, (ref) => {
            if (ref.sheet !== op.sheet) return ref;
            const [rect] = ranges([ref.rect]);
            return rect && { sheet: op.sheet, rect };
        });
    }
    return null;
}

// Every link to a range of a sheet's cells through `to`, a cell whose link is gone keeping what else it holds.
function relink(sheet: ModelSheet, to: (ref: SheetRef) => SheetRef | null): void {
    for (const [place, cell] of sheet.cells) {
        if (cell.link?.type !== 'range') continue;
        const ref = to(cell.link.ref);
        const { link: _, ...rest } = cell;
        if (ref) sheet.cells.set(place, { ...rest, link: { type: 'range', ref } });
        else if (Object.keys(rest).length > 0) sheet.cells.set(place, rest);
        else sheet.cells.delete(place);
    }
}

// The formula of every rule through the lines edit, before the ranges move. A rule of the edited sheet is read at its
// line in `hosts`, which then moves with the span; a rule of another sheet at the top left of its first range.
function linesOfRules(model: Model, op: OneSpan, hosts: Map<string, number>): RefusalKey | null {
    const edit = sheetEdit({ ...op, spans: [[op.index, op.index + op.count - 1]] });
    for (const sheet of model.sheets.values()) {
        const here = sheet.id === op.sheet;
        for (const [id, rule] of sheet.records.conditionalFormat) {
            const [top, left] = rule.ranges[0];
            const host = here ? hosts.get(id) : op.rows ? top : left;
            if (host === undefined) continue;
            const next = ruleThrough(rule, (tree) => transformLines(tree, edit, sheet.id, host).tree);
            if (next === 'key-too-long') return next;
            sheet.records.conditionalFormat.set(id, next);
            if (here) hosts.set(id, lineAfter(op, host));
        }
    }
    return null;
}

function ruleThrough(
    rule: Records['conditionalFormat'],
    through: (tree: FormulaNode) => FormulaNode,
): Records['conditionalFormat'] | 'key-too-long' {
    if (rule.type !== 'default' || rule.conditionName !== 'formula') return rule;
    const [text] = rule.conditionValue;
    const tree = typeof text === 'string' ? parseStored(text) : null;
    if (!tree || 'reason' in tree) return rule;
    const next = storedKey(through(tree));
    return typeof next === 'string' ? { ...rule, conditionValue: rule.conditionValue.with(0, next) } : 'key-too-long';
}

function applyMove(model: Model, op: MoveOp): RefusalKey | null {
    const from = model.sheets.get(op.sheet);
    const to = model.sheets.get(op.toSheet);
    if (!from || !to) return null;
    const block = op.from;
    const [top, left] = block;
    const down = op.toRow - top;
    const across = op.toColumn - left;
    // A block moved onto itself changes nothing, whatever it cuts.
    if (from === to && down === 0 && across === 0) return null;
    const shifted = ([t, l, b, r]: Rect): Rect => [t + down, l + across, b + down, r + across];
    const target = shifted(block);
    const carried = [...from.records.merge].filter(([, { rect }]) => meets(rect, block));
    if (carried.some(([, { rect }]) => !within(rect, block))) return 'merge-cut';
    const cuts: RuleCut[] = [];
    const ruleRefusal =
        cutRules(model, 'conditionalFormat', op, move(op), cuts) ?? cutRules(model, 'validation', op, move(op), cuts);
    if (ruleRefusal) return ruleRefusal;
    const cut = new Set(cuts.flatMap(({ type, before }) => (type === 'conditionalFormat' ? [before] : [])));
    const covered = [...to.records.merge].filter(
        ([id, { rect }]) => meets(rect, target) && !(from === to && carried.some(([other]) => other === id)),
    );
    // The comments the block lands on go too, but for those it brings.
    const brought = [...from.records.comment].filter(([, { row, column }]) => inside(row, column, block));
    const landed = [...to.records.comment].filter(
        ([id, { row, column }]) =>
            inside(row, column, target) && !(from === to && brought.some(([other]) => other === id)),
    );
    // The sheets refuse one by one, the one the block leaves first and the one it lands on next, as every reader asks
    // them; the engine moves the cells after. Where the block lands a cut refuses first, then a rule.
    for (const sheet of new Set([from, to, ...model.sheets.values()])) {
        if (sheet === to && covered.some(([, { rect }]) => !within(rect, target))) return 'merge-cut';
        const refusal = moveOfRules(sheet, move(op), cut);
        if (refusal) return refusal;
    }
    // A formula the block lands on is gone, so it is not asked.
    const refusal = rewrite(model.sheets.values(), (tree, host, row, column) =>
        host === to && inside(row, column, target) && !(host === from && inside(row, column, block))
            ? null
            : transformMove(tree, move(op), host.id, row, column).tree,
    );
    if (refusal) return refusal;

    const taken: [string, CellContent][] = [];
    for (const [place, cell] of from.cells) {
        const [row, column] = placeOf(place);
        if (!inside(row, column, block)) continue;
        from.cells.delete(place);
        taken.push([key(row + down, column + across), cell]);
    }
    for (const place of [...to.cells.keys()]) if (inside(...placeOf(place), target)) to.cells.delete(place);
    for (const [place, cell] of taken) to.cells.set(place, cell);
    const looks = from.looks.clone();
    from.looks.format(block, () => 0);
    to.looks.paste(looks, block, op.toRow, op.toColumn);

    // The merges wholly in the block and the comments in it go along; a merge or a comment the block lands on goes.
    for (const [id] of covered) to.records.merge.delete(id);
    for (const [id] of landed) to.records.comment.delete(id);
    for (const [id, { rect }] of carried) {
        from.records.merge.delete(id);
        to.records.merge.set(id, { rect: shifted(rect) });
    }
    for (const [id, comment] of [...from.records.comment]) {
        if (!inside(comment.row, comment.column, block)) continue;
        from.records.comment.delete(id);
        to.records.comment.set(id, { row: comment.row + down, column: comment.column + across });
    }
    // A chart on any sheet reads its cells by sheet and place: those wholly in the block it reads where they landed.
    for (const sheet of model.sheets.values()) {
        for (const [id, chart] of sheet.records.chart) {
            const next = mapChartRefs(chart, (ref) => {
                const { sheetId, row, column } = ref;
                if (sheetId !== op.sheet || !inside(row[0], column[0], block) || !inside(row[1], column[1], block)) {
                    return ref;
                }
                return {
                    sheetId: op.toSheet,
                    row: [row[0] + down, row[1] + down],
                    column: [column[0] + across, column[1] + across],
                };
            });
            if (exceedsChartSpecBytes(next)) return 'key-too-long';
            sheet.records.chart.set(id, next);
        }
    }
    // Each rule the block cut or landed on is its pieces now, wherever its id was.
    for (const { type, before } of cuts) for (const held of model.sheets.values()) held.records[type].delete(before);
    for (const { type, sheet, id, record } of cuts) if (record) setRule(sheet, type, id, record);
    // A drop-down's source wholly in the block reads its cells where they landed, the cut pieces' too.
    for (const sheet of model.sheets.values()) {
        for (const [id, validation] of sheet.records.validation) {
            const { rule } = validation;
            if (!('source' in rule) || rule.source?.sheet !== op.sheet || !within(rule.source.rect, block)) continue;
            const source = { sheet: op.toSheet, rect: shifted(rule.source.rect) };
            sheet.records.validation.set(id, { ...validation, rule: { ...rule, source } });
        }
        // So does a cell's link.
        relink(sheet, (ref) =>
            ref.sheet === op.sheet && within(ref.rect, block) ? { sheet: op.toSheet, rect: shifted(ref.rect) } : ref,
        );
    }
    return null;
}

type RuleKind = 'conditionalFormat' | 'validation';
// A piece of a rule a move cut: the rule's id before, and the sheet, id and record it is after, none when no cell is left.
type RuleCut = {
    type: RuleKind;
    before: string;
    sheet: ModelSheet;
    id: string;
    record: Records[RuleKind] | undefined;
};

function setRule(sheet: ModelSheet, type: RuleKind, id: string, record: Records[RuleKind]): void {
    if (type === 'validation' && 'rule' in record) sheet.records.validation.set(id, record);
    if (type === 'conditionalFormat' && 'type' in record) sheet.records.conditionalFormat.set(id, record);
}

// The engine's move of the op's block.
function move(op: MoveOp): Move {
    const [top, left, bottom, right] = op.from;
    const rows = bottom - top + 1;
    return {
        fromSheet: op.sheet,
        row: top,
        column: left,
        rows,
        columns: right - left + 1,
        toSheet: op.toSheet,
        toRow: op.toRow,
        toColumn: op.toColumn,
    };
}

// The rules of a type the block cuts or lands on, in order of id: a rule keeps its cells outside the block and where it
// lands, and its cells in the block go along, into the rule itself on one sheet; to another sheet they are the rule
// there when all of it goes, else a rule `${id}.${n}`, n the first count no rule of the type holds, the id cut to 55
// characters. A formula is read from where the first cell of its new ranges was before the move.
function cutRules(model: Model, type: RuleKind, op: MoveOp, moved: Move, cuts: RuleCut[]): RefusalKey | null {
    const block = op.from;
    const down = op.toRow - block[0];
    const across = op.toColumn - block[1];
    const target: Rect = [block[0] + down, block[1] + across, block[2] + down, block[3] + across];
    const sheets = [...model.sheets.values()];
    const ids = new Set<string>();
    for (const sheet of sheets) {
        for (const [id, { ranges }] of sheet.records[type]) {
            const met =
                (sheet.id === op.sheet && ranges.some((range) => meets(range, block))) ||
                (sheet.id === op.toSheet && ranges.some((range) => meets(range, target)));
            if (met) ids.add(id);
        }
    }
    const taken = new Set<string>();
    for (const id of [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
        const on = sheets.find((sheet) => sheet.records[type].has(id));
        const rule = on?.records[type].get(id);
        if (!on || !rule) continue;
        const goes: Rect[] = [];
        if (on.id === op.sheet) {
            for (const [t, l, b, r] of rule.ranges) {
                const both: Rect = [
                    Math.max(t, block[0]),
                    Math.max(l, block[1]),
                    Math.min(b, block[2]),
                    Math.min(r, block[3]),
                ];
                if (both[0] <= both[2] && both[1] <= both[3])
                    goes.push([both[0] + down, both[1] + across, both[2] + down, both[3] + across]);
            }
        }
        const cleared = [...(on.id === op.sheet ? [block] : []), ...(on.id === op.toSheet ? [target] : [])];
        const to = model.sheets.get(op.toSheet);
        if (!to) return null;
        const pieces: [ModelSheet, string, Rect[]][] = [];
        if (op.sheet === op.toSheet) pieces.push([on, id, rangesAfter(rule.ranges, cleared, goes)]);
        else {
            const stays = rangesAfter(rule.ranges, cleared, []);
            const landed = rangesAfter([], [], goes);
            if (stays.length > 0 || landed.length === 0) pieces.push([on, id, stays]);
            if (landed.length > 0) {
                let next = id;
                const held = (name: string) => taken.has(name) || sheets.some((sheet) => sheet.records[type].has(name));
                for (let n = 1; stays.length > 0 && (next === id || held(next)); n += 1)
                    next = `${id.slice(0, 55)}.${n}`;
                taken.add(next);
                pieces.push([to, next, landed]);
            }
        }
        for (const [sheet, piece, ranges] of pieces) {
            if (ranges.length > MAX_RULE_RANGES) return 'too-many-records';
            let record: Records[RuleKind] | undefined;
            if (ranges.length > 0) {
                // Read at a cell the move leaves in place, as the store picks it, else where its first cell was.
                const [stays] = sheet === to ? ranges.flatMap((range) => outsideOf(range, target)) : ranges;
                const [row, column] = ranges[0];
                const [hostRow, hostColumn] = stays ? [stays[0], stays[1]] : [row - down, column - across];
                const placed = { ...rule, ranges };
                const keyed =
                    'type' in placed
                        ? ruleThrough(placed, (tree) => transformMove(tree, moved, on.id, hostRow, hostColumn).tree)
                        : placed;
                if (keyed === 'key-too-long') return keyed;
                record = keyed;
            }
            cuts.push({ type, before: id, sheet, id: piece, record });
        }
    }
    return null;
}

// The formula of every rule of a sheet the move did not cut through it, read at the top left of its first range.
function moveOfRules(sheet: ModelSheet, moved: Move, cut: ReadonlySet<string>): RefusalKey | null {
    for (const [id, rule] of sheet.records.conditionalFormat) {
        if (cut.has(id)) continue;
        const [[row, column]] = rule.ranges;
        const next = ruleThrough(rule, (tree) => transformMove(tree, moved, sheet.id, row, column).tree);
        if (next === 'key-too-long') return next;
        sheet.records.conditionalFormat.set(id, next);
    }
    return null;
}

// A sheet op is its sheets one by one, in list order, each as the model has always applied one.
function applySheet(model: Model, op: SheetOp): RefusalKey | null {
    if ('delete' in op) {
        for (const id of op.delete) {
            if (!model.sheets.has(id)) continue;
            const others = [...model.sheets.values()].filter((sheet) => sheet.id !== id);
            if (others.every((sheet) => sheet.fields.hide)) return 'last-sheet';
            model.sheets.delete(id);
        }
        return null;
    }
    if ('copy' in op) return copySheet(model, op);
    for (const add of addedSheets(op)) {
        const refusal = addSheet(model, add);
        if (refusal) return refusal;
    }
    return null;
}

// The sheet as the model lists it, under the copy's id and order and its own name: its records take ids `id.n`, counted as they
// are listed, but its comments, which stay; a filter's columns name the new filter, and a chart reads the copy where
// it read the sheet copied, as does a formula or a formula rule. A sheet that is gone copies nothing.
function copySheet(model: Model, op: Extract<SheetOp, { copy: unknown }>): RefusalKey | null {
    const source = listedBook(contentOfModel(model)).sheets.find(({ id }) => id === op.copy);
    if (!source) return null;
    const repoint = (tree: FormulaNode) => repointSheet(tree, op.copy, op.id);
    const cells: Placed<ListedCell>[] = [];
    for (const [row, column, cell] of source.cells) {
        const tree = cell.f === undefined ? null : parseStored(cell.f);
        const next = tree && !('reason' in tree) ? repoint(tree) : tree;
        if (next === tree || !next || 'reason' in next) {
            cells.push([row, column, cell]);
            continue;
        }
        const key = storedKey(next);
        if (typeof key !== 'string') return 'key-too-long';
        cells.push([row, column, { ...cell, f: key }]);
    }
    let made = 0;
    const renamed = new Map<string, string>();
    const minted = <R>(type: string, records: { [id: string]: R } | undefined, change = (record: R) => record) =>
        records &&
        Object.fromEntries(
            Object.entries(records).map(([old, record]) => {
                const next = `${op.id}.${made++}`;
                renamed.set(`${type} ${old}`, next);
                return [next, change(record)];
            }),
        );
    const { records } = source;
    const copied: SheetContent['records'] = {
        merge: minted('merge', records.merge),
        filter: minted('filter', records.filter),
    };
    copied.filterColumn = minted('filterColumn', records.filterColumn, (column) => ({
        ...column,
        filter: renamed.get(`filter ${column.filter}`) ?? column.filter,
    }));
    copied.conditionalFormat = minted('conditionalFormat', records.conditionalFormat);
    for (const [id, rule] of Object.entries(copied.conditionalFormat ?? {})) {
        const through = ruleThrough(rule, repoint);
        if (through === 'key-too-long') return through;
        if (copied.conditionalFormat) copied.conditionalFormat[id] = through;
    }
    copied.validation = minted('validation', records.validation, (validation) => {
        const { rule } = validation;
        if (!('source' in rule) || rule.source?.sheet !== op.copy) return validation;
        return { ...validation, rule: { ...rule, source: { ...rule.source, sheet: op.id } } };
    });
    copied.image = minted('image', records.image);
    copied.chart = minted('chart', records.chart, (chart) =>
        mapChartRefs(chart, (ref) => (ref.sheetId === op.copy ? { ...ref, sheetId: op.id } : ref)),
    );
    if (Object.values(copied.chart ?? {}).some(exceedsChartSpecBytes)) return 'key-too-long';
    const fields = { ...source.fields, order: op.order };
    return addSheet(model, { ...source, id: op.id, fields, cells, records: copied }, true);
}

function addSheet(model: Model, add: ListedSheet, copy = false): RefusalKey | null {
    // A sheet whose id the workbook holds is skipped alone.
    if (model.sheets.has(add.id)) return null;
    // One whose records bring an id the book holds for their type is refused.
    const ids = (records: SheetContent['records']) =>
        Object.entries(records).flatMap(([type, of]) => Object.keys(of ?? {}).map((id) => `${type} ${id}`));
    const held = new Set([...model.sheets.values()].flatMap((sheet) => ids(listed(sheet.records))));
    if (ids(add.records).some((id) => held.has(id))) return 'id-in-use';
    // A name in use takes the first free suffix, from ` (2)`, with the name cut to make room for it. A copy always
    // takes one, in place of the suffix its source's name ends in.
    const taken = new Set([...model.sheets.values()].map((sheet) => sheetNameKey(sheet.fields.name)));
    const base = copy ? add.fields.name.replace(/ \(\d+\)$/, '') : add.fields.name;
    let name = base;
    for (let n = 2; taken.has(sheetNameKey(name)) || (copy && n === 2); n += 1) {
        const suffix = ` (${n})`;
        name = `${base.slice(0, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
    }
    // The new sheet's formulas enter as a load's do. A formula of the workbook typed with the new sheet's name binds to
    // it, and is refused where that is too long a text.
    const sheet = sheetOf(model, { ...add, fields: { ...add.fields, name } }, [
        { id: add.id, name },
        ...namedOf(model),
    ]);
    const refusal = rewrite(model.sheets.values(), (tree) => bindSheet(tree, name, sheet.id));
    if (refusal) return refusal;
    model.sheets.set(sheet.id, sheet);
    return null;
}
