// The one door where ops someone else wrote, such as a peer's batch in the log or a sheet in a stored snapshot, become
// ops the workbook trusts. `readBatch` bounds a batch's text before it parses it, and each check is pure and reads one
// op: every place on the grid, every object holding only the keys its type lists, every text, list and key within its
// bound. A batch with one op that fails is not read at all, so every reader skips the same batches. What an op reads
// from the book, such as whether its sheet or a column's filter exists, is the applier's to check.

import { ERROR_LITERALS, GRID_COLUMNS, GRID_ROWS, LAST_SERIAL, MAX_STORED_LENGTH } from '@workspace/formula/text';
import { exceedsChartSpecBytes } from '../charts/limits';
import { isHexColor, parseRgb } from '../constants/colors';
import { isRecord } from '../core/guards';
import { isSafeFileName } from '../validation/text';
import { isValidFractionalIndex } from '../vector/fractional-index';
import { CORNERS, SERIES_FILL_STYLES, STROKE_STYLES } from '../vector/types';
import { BORDER_STYLES } from './borders';
import {
    MAX_BATCH_JSON,
    MAX_HELP_TEXT,
    MAX_ID_LENGTH,
    MAX_LIST_OPTIONS,
    MAX_ORDER_KEY,
    MAX_RECORDS_PER_TYPE,
    MAX_RUNS_PER_CELL,
    MAX_SHORT_TEXT,
    MAX_STYLE_RUNS,
    MAX_TEXT_LENGTH,
} from './limits';
import type {
    Batch,
    CellAttrs,
    CellContent,
    CellRecord,
    ChartRecord,
    ConditionalFormatRecord,
    DefaultRuleRecord,
    FormatOp,
    ImageRecord,
    InputContent,
    InputOp,
    LineAttrs,
    LinesOp,
    MoveOp,
    Op,
    RecordOp,
    Records,
    RecordType,
    Rect,
    ReorderOp,
    Run,
    RunStyle,
    SheetContent,
    SheetFields,
    SheetOp,
    SheetRef,
} from './ops';
import { keepsRecord } from './ops';
import { MAX_RULE_RANGES } from './range-rules';
import { disjoint } from './rect';
import { isSheetName } from './sheet-name';
import type {
    BorderSide,
    CellLink,
    CellLinkType,
    ConditionalFormatConditionName,
    DataValidationRule,
    ListOption,
    RuleLook,
    ScaleStop,
    ValueCondition,
} from './types';

type Check = (value: unknown) => boolean;
// The fields of a type, each with its check and whether the type requires it, so a field the table misses or a wrong
// flag fails the build.
type Fields<T> = {
    readonly [K in keyof T]-?: readonly [check: Check, required: Partial<Pick<T, K>> extends Pick<T, K> ? false : true];
};
// `of` is never set: it names the type the table describes, so a value that passes the table reads as one.
type Table<T> = {
    readonly checks: ReadonlyMap<string, Check>;
    readonly required: ReadonlySet<string>;
    readonly of?: T;
};

// A batch of ops from its JSON text when the text is within MAX_BATCH_JSON, parses and every op in it is valid, else
// null. The length is read before the parse, so a text past it costs nothing. A copy of a sheet is a few bytes that
// every reader builds whole, so it stands alone in its batch: copies and deletes of them cannot pile up in one.
export function readBatch(text: string): Batch | null {
    if (text.length > MAX_BATCH_JSON) return null;
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    if (!isOf(value, BATCH)) return null;
    return value.ops.length === 1 || !value.ops.some((op) => op.kind === 'sheet' && 'copy' in op) ? value : null;
}

// Sheets whole, as a snapshot lists them and a `sheet` op adds them: at least one, no id twice, and every formula names
// one of the texts beside them by index, which it marks in `named`. Its caller hands it a value built from
// `JSON.parse`, so no getter, hole or `undefined` can stand in it.
export function isSheetList(value: unknown, named: Uint8Array): value is SheetContent[] {
    if (!Array.isArray(value) || value.length === 0) return false;
    for (const sheet of value) {
        if (!isOf(sheet, SHEET_CONTENT) || !isBands(sheet.bands, sheet.looks.length) || !isCellRuns(sheet.cells, named))
            return false;
    }
    return new Set(value.map(({ id }) => id)).size === value.length;
}

// Formula texts as an op or a snapshot lists them: each a stored key, and none twice.
export function isTexts(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(isStoredKey) && new Set(value).size === value.length;
}

// The generation and the clock as a batch carries them, and a snapshot its last batch's.
export function isGeneration(value: unknown): value is number {
    return isCount(value, Number.MAX_SAFE_INTEGER);
}

export function isNow(value: unknown): value is number {
    return isFiniteNumber(value) && value >= 0 && value < LAST_SERIAL + 1;
}

// A record of a type made whole, as a make sets it and a snapshot holds it.
export function isWholeRecord(type: Exclude<RecordType, 'sheet'>, value: unknown): boolean {
    return RECORD_KINDS[type].whole(value);
}

// A cell's link, as a cell holds it and a format sets it.
export function isCellLink(value: unknown): boolean {
    return isOfType(value, LINKS);
}

// The name of a file in the sheet's media folder an image record refers to, never a path.
export function isMediaName(value: unknown): value is string {
    return isShort(value) && isSafeFileName(value);
}

// A draw's seed is read as a signed 32-bit integer.
export function isSeed(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= -(2 ** 31) && value < 2 ** 31;
}

function isOp(value: unknown): value is Op {
    if (!isRecord(value)) return false;
    switch (value['kind']) {
        case 'input':
            return (
                isOf(value, INPUT) &&
                (value.runs?.length ?? 0) + (value.cells?.length ?? 0) > 0 &&
                namesAll(value.texts, (named) => namesInputs(named, value.runs, value.cells))
            );
        case 'format':
            if (!('lines' in value)) return isOf(value, CELL_FORMAT) && namesKeys(value.set, value.clear);
            return (
                isOf(value, LINE_FORMAT) &&
                namesKeys(value.set, value.clear) &&
                endsOn(value.spans, value.lines === 'rows')
            );
        case 'record': {
            if (!isOf(value, RECORD_OP)) return false;
            const { sheet, type, id, set, whole } = value;
            const kind = RECORD_KINDS[type];
            if (type === 'sheet') return sheet === id && whole === undefined && kind.change(set);
            return whole === 1 ? kind.whole(set) : set === undefined || kind.change(set);
        }
        case 'lines':
            return isOf(value, LINES) && endsOn(value.spans, value.rows) && (value.insert || value.like === undefined);
        case 'move': {
            if (!isOf(value, MOVE)) return false;
            const [top, left, bottom, right] = value.from;
            return isRow(value.toRow + bottom - top) && isColumn(value.toColumn + right - left);
        }
        case 'reorder': {
            if (!isOf(value, REORDER)) return false;
            const [top, left, bottom, right] = value.rect;
            return isOrder(value.order, value.rows ? bottom - top + 1 : right - left + 1);
        }
        case 'sheet':
            if ('copy' in value) return isOf(value, SHEET_COPY) && value.copy !== value.id;
            if (!('add' in value)) return isOf(value, SHEET_DELETE);
            if (!isOf(value, SHEET_ADD)) return false;
            return namesAll(value.texts, (named) => isSheetList(value.add, named));
        default:
            return false;
    }
}

// A reorder's order: every line of its rectangle once, and not each where it stands, so an op has one form.
function isOrder(value: unknown, lines: number): boolean {
    if (!Array.isArray(value) || value.length !== lines) return false;
    const seen = new Uint8Array(lines);
    let moved = false;
    for (const [at, from] of value.entries()) {
        if (!isCount(from, lines - 1) || seen[from] === 1) return false;
        seen[from] = 1;
        moved ||= from !== at;
    }
    return moved;
}

// A format names a key, and never one it both sets and clears, which would read as either by which a reader applies
// first.
function namesKeys(set: object | undefined, clear: readonly string[] = []): boolean {
    if (set !== undefined && clear.some((key) => Object.hasOwn(set, key))) return false;
    return clear.length > 0 || (set !== undefined && Object.keys(set).length > 0);
}

// Every formula of an op names one of its texts, which `read` marks, and every text is named: with no text twice, an op
// has one form.
function namesAll(texts: readonly string[] = [], read: (named: Uint8Array) => boolean): boolean {
    const named = new Uint8Array(texts.length);
    return read(named) && named.every(isOne);
}

// The runs and cells of an input, each formula marked in `named`.
function namesInputs(named: Uint8Array, runs: InputOp['runs'] = [], cells: InputOp['cells'] = []): boolean {
    const name = (content: InputContent | null) => content?.f === undefined || names(content.f, named);
    return runs.every(([, content]) => name(content)) && cells.every(([, , content]) => name(content));
}

// Whether a formula's index names one of the texts, marking it named.
function names(index: unknown, named: Uint8Array): boolean {
    if (!isCount(index, named.length - 1)) return false;
    named[index] = 1;
    return true;
}

// The texts of an op: at least one.
function isTextList(value: unknown): boolean {
    return isTexts(value) && value.length > 0;
}

// `v` with `e` is an error literal, `s` stands with neither `v` nor `f`, and `spill` stands on a value with no `f`. An
// empty cell is null in an input and absent from a sheet's cells, so a cell names a key.
function isCell<T extends CellContent<string | number> & { spill?: 1 }>(value: unknown, fields: Table<T>): value is T {
    if (!isOf(value, fields)) return false;
    const { v, e, f, s, link, qp, spill } = value;
    if (v === undefined && f === undefined && s === undefined && link === undefined && qp === undefined) return false;
    if (e !== undefined && (typeof v !== 'string' || !ERRORS.has(v))) return false;
    if (s !== undefined && (v !== undefined || f !== undefined)) return false;
    return spill === undefined || (f === undefined && v !== undefined);
}

function isInputContent(value: unknown): boolean {
    return value === null || isCell(value, INPUT_CONTENT);
}

// A snapshot writes the negative zero as zero, so a reader that replayed it and one that loaded it would differ.
function isScalar(value: unknown): boolean {
    return typeof value === 'boolean' || (isFiniteNumber(value) && !Object.is(value, -0)) || isLongText(value);
}

function isStoredKey(value: unknown): boolean {
    return typeof value === 'string' && value.length <= MAX_STORED_LENGTH && value.startsWith('=');
}

// The runs' texts join into the cell's value, so together they keep the bound of one text.
function isRichText(value: unknown): boolean {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_RUNS_PER_CELL) return false;
    let length = 0;
    for (const run of value) {
        if (!isOf(run, RUN)) return false;
        length += run.v.length;
    }
    return length <= MAX_TEXT_LENGTH;
}

// A list of placed cells, sorted by column then row with no place twice.
function isCellList(value: unknown): boolean {
    if (!Array.isArray(value)) return false;
    let lastRow = -1;
    let lastColumn = -1;
    for (const entry of value) {
        if (!Array.isArray(entry) || entry.length !== 3) return false;
        const [row, column, cell] = entry;
        if (!isRow(row) || !isColumn(column) || !isInputContent(cell)) return false;
        if (column < lastColumn || (column === lastColumn && row <= lastRow)) return false;
        lastRow = row;
        lastColumn = column;
    }
    return true;
}

// A sheet's cells as runs down its columns, each inside the grid, ascending with no cell twice, and no two that touch,
// as two runs that touch are one: so a sheet has the one form a workbook writes.
function isCellRuns(value: unknown, named: Uint8Array): boolean {
    if (!Array.isArray(value)) return false;
    let lastColumn = -1;
    let free = 0;
    for (const run of value) {
        if (!Array.isArray(run) || run.length < 3) return false;
        const column = run[0];
        const top = run[1];
        if (!isColumn(column) || !isRow(top) || !isRow(top + run.length - 3)) return false;
        if (column < lastColumn || (column === lastColumn && top <= free)) return false;
        for (let at = 2; at < run.length; at += 1) if (!isRunCell(run[at], named)) return false;
        lastColumn = column;
        free = top + run.length - 2;
    }
    return true;
}

// A cell of a run: a value, a formula as `[index, value?, 1?]` with an error value beside the 1, or a record for
// what neither says.
function isRunCell(cell: unknown, named: Uint8Array): boolean {
    if (typeof cell !== 'object' || cell === null) return isScalar(cell);
    if (!Array.isArray(cell))
        return isCell(cell, CELL_RECORD) && keepsRecord(cell) && (cell.f === undefined || names(cell.f, named));
    const [f, v, e] = cell;
    if (cell.length > 3 || !names(f, named) || (cell.length > 1 && !isScalar(v))) return false;
    return cell.length < 3 || (e === 1 && typeof v === 'string' && ERRORS.has(v));
}

function isRuns(value: unknown): boolean {
    if (!Array.isArray(value)) return false;
    const rects: Rect[] = [];
    for (const run of value) {
        if (!Array.isArray(run) || run.length !== 2 || !isRect(run[0]) || !isInputContent(run[1])) return false;
        rects.push(run[0]);
    }
    return disjoint(rects);
}

// Bands are flat: first column, n, then n pairs of start row and look index, columns and rows ascending.
function isBands(value: readonly unknown[], lookCount: number): boolean {
    let at = 0;
    let lastColumn = -1;
    while (at < value.length) {
        const first = value[at];
        const count = value[at + 1];
        if (!isColumn(first) || first <= lastColumn || !isCount(count, GRID_ROWS)) return false;
        let lastRow = -1;
        for (let pair = at + 2; pair < at + 2 + 2 * count; pair += 2) {
            const start = value[pair];
            if (!isRow(start) || start <= lastRow || !isCount(value[pair + 1], lookCount)) return false;
            lastRow = start;
        }
        lastColumn = first;
        at += 2 + 2 * count;
    }
    return true;
}

// A list of spans of `count` lines, ascending and disjoint, each read from its item by `spanOf`.
function isAscending(value: unknown, count: number, spanOf: (item: unknown) => unknown): boolean {
    if (!Array.isArray(value)) return false;
    let last = -1;
    for (const item of value) {
        const span = spanOf(item);
        if (!isSpan(span, count) || span[0] <= last) return false;
        last = span[1];
    }
    return true;
}

// The spans of a line op: at least one, ascending, and no two touching, as two that touch are one span. So an op has
// one form, and the most spans it can list is every other line of its axis.
function isLineSpans(value: unknown): boolean {
    if (!Array.isArray(value) || value.length === 0) return false;
    let free = 0;
    for (const span of value) {
        if (!isSpan(span, GRID_ROWS) || span[0] < free) return false;
        free = span[1] + 2;
    }
    return true;
}

// Every span of a line op is held to the rows, the longer line, so columns hold the last one to theirs here.
function endsOn(spans: readonly (readonly number[])[], rows: boolean): boolean {
    return rows || spans[spans.length - 1][1] < GRID_COLUMNS;
}

// The ids a `sheet` op deletes: at least one, and none twice.
function isSheetIds(value: unknown): boolean {
    return Array.isArray(value) && value.length > 0 && value.every(isSheetId) && new Set(value).size === value.length;
}

// A line run's span, when the run is a span beside the attributes of its lines.
function lineRunSpan(run: unknown): unknown {
    return Array.isArray(run) && run.length === 2 && isOf(run[1], LINE) ? run[0] : undefined;
}

// A sheet holds only what edits can make: merges that share no cell, as the applier refuses a merge over another, and
// at most one filter with every column naming it, as a filter replaces the one before and a column needs its filter.
function isSheetRecords(value: unknown): boolean {
    if (!isRecord(value)) return false;
    const merges: Rect[] = [];
    const filters = new Set<string>();
    const named = new Set<string>();
    for (const type in value) {
        const records = value[type];
        if (type === 'sheet' || !Object.hasOwn(RECORD_KINDS, type) || !isRecord(records)) return false;
        let count = 0;
        for (const id in records) {
            count += 1;
            const record = records[id];
            if (count > MAX_RECORDS_PER_TYPE || !isId(id) || !RECORD_KINDS[type].whole(record)) return false;
            if (type === 'merge' && isRecord(record) && isRect(record['rect'])) merges.push(record['rect']);
            if (type === 'filter') filters.add(id);
            if (type === 'filterColumn' && isRecord(record) && isId(record['filter'])) named.add(record['filter']);
        }
    }
    return disjoint(merges) && filters.size <= 1 && [...named].every((filter) => filters.has(filter));
}

function table<T>(fields: Fields<T>): Table<T> {
    const entries = Object.entries<readonly [Check, boolean]>(fields);
    return {
        checks: new Map(entries.map(([key, [check]]) => [key, check])),
        required: new Set(entries.filter(([, [, required]]) => required).map(([key]) => key)),
    };
}

// A value of the table's type: only its fields, each valid, every required one present. An optional field it lacks is
// absent, never null, so a value has one form.
function isOf<T>(value: unknown, { checks, required }: Table<T>): value is T {
    if (!isRecord(value)) return false;
    let present = 0;
    for (const key in value) {
        if (!checks.get(key)?.(value[key])) return false;
        if (required.has(key)) present += 1;
    }
    return present === required.size;
}

// A change of named fields: at least one, and null clears only a field the type does not require.
function isChange<T>(value: unknown, { checks, required }: Table<T>): boolean {
    if (!isRecord(value)) return false;
    let named = 0;
    for (const key in value) {
        const item = value[key];
        const check = checks.get(key);
        if (check === undefined || (item === null ? required.has(key) : !check(item))) return false;
        named += 1;
    }
    return named > 0;
}

function isKeyList<T>(value: unknown, { checks }: Table<T>): boolean {
    return Array.isArray(value) && value.every((key) => typeof key === 'string' && checks.has(key));
}

// A value of the table its `type` names.
function isOfType(value: unknown, tables: { readonly [type: string]: Table<unknown> }): boolean {
    if (!isRecord(value)) return false;
    const type = value['type'];
    return typeof type === 'string' && Object.hasOwn(tables, type) && isOf(value, tables[type]);
}

function isConditionalFormat(value: unknown): boolean {
    if (isOf(value, DATA_BAR) || isOf(value, COLOR_GRADATION)) return true;
    if (!isOf(value, DEFAULT_RULE)) return false;
    return value.conditionName !== 'formula' || isStoredKey(value.conditionValue[0]);
}

// A list's cells hold its picks joined by commas, so the options of a list that takes several hold none.
function isValidationRule(value: unknown): boolean {
    if (!isRecord(value)) return false;
    switch (value['type']) {
        case 'list':
            if ('source' in value) return isOf(value, SOURCE_LIST);
            return isOf(value, OPTION_LIST) && (value.several === undefined || value.options.every(hasNoComma));
        case 'number':
            return isOf(value, NUMBER_RULE) && value.values.length === VALUE_COUNT[value.condition];
        case 'length':
            return isOf(value, LENGTH_RULE) && value.values.length === VALUE_COUNT[value.condition];
        case 'date':
            return isOf(value, DATE_RULE) && value.values.length === VALUE_COUNT[value.condition];
        default:
            return isOfType(value, { text: TEXT_RULE, tickBox: TICK_BOX });
    }
}

function hasNoComma({ text }: ListOption): boolean {
    return !text.includes(',');
}

// A list's options: at least one and at most MAX_LIST_OPTIONS, none twice.
function isOptions(value: unknown): boolean {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LIST_OPTIONS) return false;
    const texts = new Set<string>();
    for (const option of value) {
        if (!isOf(option, OPTION)) return false;
        texts.add(option.text);
    }
    return texts.size === value.length;
}

// A rule's values, one or two, each passing `check`; its condition says how many.
function isValues(check: Check): Check {
    return (value) => Array.isArray(value) && (value.length === 1 || value.length === 2) && value.every(check);
}

// A JSON object key `__proto__` reaches no own property when a reader writes it back into an object.
function isId(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH && value !== '__proto__';
}

// A sheet id stands in a stored key's sheet prefix, which a bracket would end.
function isSheetId(value: unknown): value is string {
    return isId(value) && !value.includes('[') && !value.includes(']');
}

function isCount(value: unknown, most: number): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= most;
}

function isRow(value: unknown): value is number {
    return isCount(value, GRID_ROWS - 1);
}

function isColumn(value: unknown): value is number {
    return isCount(value, GRID_COLUMNS - 1);
}

function isRect(value: unknown): value is Rect {
    if (!Array.isArray(value) || value.length !== 4) return false;
    const [top, left, bottom, right] = value;
    return isRow(top) && isColumn(left) && isRow(bottom) && isColumn(right) && top <= bottom && left <= right;
}

function isSpan(value: unknown, count: number): value is readonly number[] {
    if (!Array.isArray(value) || value.length !== 2) return false;
    const [first, last] = value;
    return isCount(first, count - 1) && isCount(last, count - 1) && first <= last;
}

function isRuleRanges(value: unknown): boolean {
    return Array.isArray(value) && value.length > 0 && value.length <= MAX_RULE_RANGES && value.every(isRect);
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isShort(value: unknown): value is string {
    return typeof value === 'string' && value.length <= MAX_SHORT_TEXT;
}

function isText(value: unknown): value is string {
    return typeof value === 'string';
}

function isLongText(value: unknown): value is string {
    return typeof value === 'string' && value.length <= MAX_TEXT_LENGTH;
}

function isOne(value: unknown): boolean {
    return value === 1;
}

function isBoolean(value: unknown): boolean {
    return typeof value === 'boolean';
}

function isSize(value: unknown): boolean {
    return isFiniteNumber(value) && value >= 0;
}

function isColor(value: unknown): boolean {
    return isShort(value) && (isHexColor(value, [3, 4, 6, 8]) || parseRgb(value) !== undefined);
}

function isOrderKey(value: unknown): boolean {
    return (
        typeof value === 'string' &&
        value.length <= MAX_ORDER_KEY &&
        isValidFractionalIndex(value, undefined, undefined)
    );
}

function isListOf(value: unknown, check: Check): boolean {
    return Array.isArray(value) && value.every(check);
}

function isOneOf(values: readonly string[]): Check {
    return (value) => values.some((item) => item === value);
}

const ERRORS: ReadonlySet<string> = new Set(ERROR_LITERALS);

const RUN_STYLE: Fields<RunStyle> = {
    bl: [isOne, false],
    it: [isOne, false],
    ff: [(value) => isFiniteNumber(value) || isShort(value), false],
    fs: [(value) => isFiniteNumber(value) && value > 0, false],
    fc: [isShort, false],
    cl: [isOne, false],
    un: [isOne, false],
};
const RUN = table<Run>({ ...RUN_STYLE, v: [isText, true] });
const BORDER_SIDE = table<BorderSide>({
    style: [(value) => isCount(value, Number.MAX_SAFE_INTEGER) && Object.hasOwn(BORDER_STYLES, value), true],
    color: [isColor, true],
});
const isBorderSide: Check = (value) => isOf(value, BORDER_SIDE);
const LOOK_FIELDS: Fields<CellAttrs> = {
    ...RUN_STYLE,
    fa: [isShort, false],
    ht: [isFiniteNumber, false],
    vt: [isFiniteNumber, false],
    tb: [isShort, false],
    bg: [isShort, false],
    rt: [(value) => value === 'vertical' || (isFiniteNumber(value) && value >= -90 && value <= 90), false],
    bdt: [isBorderSide, false],
    bdb: [isBorderSide, false],
    bdl: [isBorderSide, false],
    bdr: [isBorderSide, false],
    bdd: [isBorderSide, false],
};
const LOOK = table(LOOK_FIELDS);
const SHEET_REF = table<SheetRef>({ sheet: [isSheetId, true], rect: [isRect, true] });
const isSheetRef: Check = (value) => isOf(value, SHEET_REF);
type LinkOf<T extends CellLinkType> = Extract<CellLink, { type: T }>;
const LINKS: { readonly [T in CellLinkType]: Table<LinkOf<T>> } = {
    webpage: table<LinkOf<'webpage'>>({ type: [isOneOf(['webpage']), true], address: [isLongText, true] }),
    sheet: table<LinkOf<'sheet'>>({ type: [isOneOf(['sheet']), true], sheet: [isSheetId, true] }),
    range: table<LinkOf<'range'>>({ type: [isOneOf(['range']), true], ref: [isSheetRef, true] }),
};
const LINE = table<LineAttrs>({ size: [isSize, false], custom: [isOne, false], hidden: [isOne, false] });

const CONTENT_FIELDS: Fields<CellContent> = {
    v: [isScalar, false],
    e: [isOne, false],
    f: [isStoredKey, false],
    s: [isRichText, false],
    link: [isCellLink, false],
    qp: [isOne, false],
};
const INPUT_CONTENT_FIELDS: Fields<InputContent> = {
    ...CONTENT_FIELDS,
    f: [(value) => isCount(value, Number.MAX_SAFE_INTEGER), false],
};
const INPUT_CONTENT = table(INPUT_CONTENT_FIELDS);
const CELL_RECORD = table<CellRecord>({ ...INPUT_CONTENT_FIELDS, spill: [isOne, false] });

type CellFormatOp = Extract<FormatOp, { ranges: unknown }>;
type LineFormatOp = Extract<FormatOp, { lines: unknown }>;
// A record op before its `set` is read by its type and `whole`.
type RecordOpShape = Omit<RecordOp, 'set'> & { set?: Record<string, unknown> };

const FORMAT = table<NonNullable<CellFormatOp['set']>>({ ...LOOK_FIELDS, link: [isCellLink, false] });
const BATCH = table<Batch>({
    g: [isGeneration, true],
    now: [isNow, true],
    seed: [isSeed, true],
    ops: [(value) => isListOf(value, isOp), true],
});
const INPUT = table<InputOp>({
    kind: [(value) => value === 'input', true],
    sheet: [isSheetId, true],
    texts: [isTextList, false],
    runs: [isRuns, false],
    cells: [isCellList, false],
});
const CELL_FORMAT = table<CellFormatOp>({
    kind: [(value) => value === 'format', true],
    sheet: [isSheetId, true],
    // The rectangles share no cell, so the looks under them are written in one pass and each cell once.
    ranges: [(value) => Array.isArray(value) && value.length > 0 && value.every(isRect) && disjoint(value), true],
    set: [(value) => isOf(value, FORMAT), false],
    clear: [(value) => isKeyList(value, FORMAT), false],
});
const LINE_FORMAT = table<LineFormatOp>({
    kind: [(value) => value === 'format', true],
    sheet: [isSheetId, true],
    lines: [(value) => value === 'rows' || value === 'columns', true],
    spans: [isLineSpans, true],
    set: [(value) => isOf(value, LINE), false],
    clear: [(value) => isKeyList(value, LINE), false],
});
const RECORD_OP = table<RecordOpShape>({
    kind: [(value) => value === 'record', true],
    sheet: [isSheetId, true],
    type: [(value) => typeof value === 'string' && Object.hasOwn(RECORD_KINDS, value), true],
    id: [isId, true],
    set: [isRecord, false],
    whole: [isOne, false],
});
const LINES = table<LinesOp>({
    kind: [(value) => value === 'lines', true],
    sheet: [isSheetId, true],
    rows: [isBoolean, true],
    insert: [isBoolean, true],
    spans: [isLineSpans, true],
    like: [(value) => value === 'before' || value === 'after', false],
});
const MOVE = table<MoveOp>({
    kind: [(value) => value === 'move', true],
    sheet: [isSheetId, true],
    from: [isRect, true],
    toSheet: [isSheetId, true],
    toRow: [isRow, true],
    toColumn: [isColumn, true],
});
const REORDER = table<ReorderOp>({
    kind: [(value) => value === 'reorder', true],
    sheet: [isSheetId, true],
    rect: [isRect, true],
    rows: [isBoolean, true],
    order: [Array.isArray, true],
});
const SHEET_COPY = table<Extract<SheetOp, { copy: unknown }>>({
    kind: [(value) => value === 'sheet', true],
    copy: [isSheetId, true],
    // The copy's records take ids `${id}.${n}`, n counting them, which must fit an id too: eight digits is far past
    // what a book can hold.
    id: [(value) => isSheetId(value) && value.length <= MAX_ID_LENGTH - 9, true],
    order: [isOrderKey, true],
});
const SHEET_ADD = table<Extract<SheetOp, { add: unknown }>>({
    kind: [(value) => value === 'sheet', true],
    texts: [isTextList, false],
    // Its sheets are read against its texts once the rest holds.
    add: [Array.isArray, true],
});
const SHEET_DELETE = table<Extract<SheetOp, { delete: unknown }>>({
    kind: [(value) => value === 'sheet', true],
    delete: [isSheetIds, true],
});

const SHEET_FIELDS: Fields<SheetFields> = {
    name: [(value) => typeof value === 'string' && isSheetName(value), true],
    order: [isOrderKey, true],
    hide: [isOne, false],
    color: [isShort, false],
    grid: [(value) => value === 0, false],
    defaultRowHeight: [isSize, false],
    defaultColWidth: [isSize, false],
    frozenRows: [(value) => isCount(value, GRID_ROWS), false],
    frozenColumns: [(value) => isCount(value, GRID_COLUMNS), false],
};
const SHEET = table(SHEET_FIELDS);
const SHEET_CONTENT = table<SheetContent>({
    id: [isSheetId, true],
    fields: [(value) => isOf(value, SHEET), true],
    looks: [
        (value) => Array.isArray(value) && value.length <= MAX_STYLE_RUNS && value.every((look) => isOf(look, LOOK)),
        true,
    ],
    // Its look indexes are read against the looks once the rest holds.
    bands: [Array.isArray, true],
    rows: [(value) => isAscending(value, GRID_ROWS, lineRunSpan), true],
    columns: [(value) => isAscending(value, GRID_COLUMNS, lineRunSpan), true],
    records: [isSheetRecords, true],
    // Its formula indexes are read against the texts beside it once the rest holds.
    cells: [Array.isArray, true],
});

const CONDITION_NAMES: Record<ConditionalFormatConditionName, true> = {
    greaterThan: true,
    greaterThanOrEqual: true,
    lessThan: true,
    lessThanOrEqual: true,
    equal: true,
    notEqual: true,
    textContains: true,
    between: true,
    notBetween: true,
    occurrenceDate: true,
    duplicateValue: true,
    top10: true,
    top10_percent: true,
    last10: true,
    last10_percent: true,
    aboveAverage: true,
    belowAverage: true,
    formula: true,
};
const isPercent: Check = (value) => isFiniteNumber(value) && value >= 0 && value <= 100;
const STOP_PLACES: readonly Table<unknown>[] = [
    table<{ number: number }>({ number: [isFiniteNumber, true] }),
    table<{ percent: number }>({ percent: [isPercent, true] }),
    table<{ percentile: number }>({ percentile: [isPercent, true] }),
];
const SCALE_STOP = table<ScaleStop>({
    color: [isColor, true],
    at: [(value) => value === 'min' || value === 'max' || STOP_PLACES.some((place) => isOf(value, place)), true],
});
const DATA_BAR = table<Extract<ConditionalFormatRecord, { type: 'dataBar' }>>({
    ranges: [isRuleRanges, true],
    order: [isOrderKey, true],
    type: [(value) => value === 'dataBar', true],
    color: [isColor, true],
});
const COLOR_GRADATION = table<Extract<ConditionalFormatRecord, { type: 'colorGradation' }>>({
    ranges: [isRuleRanges, true],
    order: [isOrderKey, true],
    type: [(value) => value === 'colorGradation', true],
    stops: [
        (value) =>
            Array.isArray(value) &&
            (value.length === 2 || value.length === 3) &&
            value.every((stop) => isOf(stop, SCALE_STOP)),
        true,
    ],
});
const RULE_LOOK = table<RuleLook>({
    fc: [isColor, false],
    bg: [isColor, false],
    bl: [isOne, false],
    it: [isOne, false],
    un: [isOne, false],
    cl: [isOne, false],
});
const DEFAULT_RULE = table<DefaultRuleRecord>({
    ranges: [isRuleRanges, true],
    order: [isOrderKey, true],
    type: [(value) => value === 'default', true],
    look: [(value) => isOf(value, RULE_LOOK), true],
    stop: [isOne, false],
    conditionName: [(value) => typeof value === 'string' && Object.hasOwn(CONDITION_NAMES, value), true],
    conditionValue: [(value) => isListOf(value, (item) => isFiniteNumber(item) || isLongText(item)), true],
});

type RuleOf<T extends DataValidationRule['type']> = Extract<DataValidationRule, { type: T }>;
const VALUE_COUNT: { readonly [C in ValueCondition]: number } = {
    between: 2,
    notBetween: 2,
    equal: 1,
    notEqual: 1,
    greaterThan: 1,
    greaterThanOrEqual: 1,
    lessThan: 1,
    lessThanOrEqual: 1,
};
const isCondition: Check = (value) => typeof value === 'string' && Object.hasOwn(VALUE_COUNT, value);
const NOTE: Fields<Pick<DataValidationRule, 'help' | 'reject'>> = {
    help: [(value) => typeof value === 'string' && value.length <= MAX_HELP_TEXT, false],
    reject: [isOne, false],
};
const OPTION = table<ListOption>({
    text: [(value) => isShort(value) && value.length > 0, true],
    color: [isColor, false],
});
const OPTION_LIST = table<Extract<RuleOf<'list'>, { options: unknown }>>({
    ...NOTE,
    type: [isOneOf(['list']), true],
    options: [isOptions, true],
    several: [isOne, false],
});
const SOURCE_LIST = table<Extract<RuleOf<'list'>, { source: unknown }>>({
    ...NOTE,
    type: [isOneOf(['list']), true],
    source: [(value) => value === null || isSheetRef(value), true],
    several: [isOne, false],
});
const NUMBER_RULE = table<RuleOf<'number'>>({
    ...NOTE,
    type: [isOneOf(['number']), true],
    kind: [isOneOf(['whole', 'decimal']), false],
    condition: [isCondition, true],
    values: [isValues(isFiniteNumber), true],
});
const LENGTH_RULE = table<RuleOf<'length'>>({
    ...NOTE,
    type: [isOneOf(['length']), true],
    condition: [isCondition, true],
    values: [isValues((value) => isCount(value, Number.MAX_SAFE_INTEGER)), true],
});
// A date is a whole day's serial.
const DATE_RULE = table<RuleOf<'date'>>({
    ...NOTE,
    type: [isOneOf(['date']), true],
    condition: [isCondition, true],
    values: [isValues((value) => isCount(value, LAST_SERIAL)), true],
});
const TEXT_RULE = table<RuleOf<'text'>>({
    ...NOTE,
    type: [isOneOf(['text']), true],
    match: [isOneOf(['contains', 'notContains', 'exactly']), true],
    text: [isShort, true],
});
const TICK_BOX = table<RuleOf<'tickBox'>>({
    ...NOTE,
    type: [isOneOf(['tickBox']), true],
    checked: [isShort, true],
    unchecked: [isShort, true],
});
const CONDITION = table<NonNullable<Records['filterColumn']['condition']>>({
    name: [isShort, true],
    values: [(value) => isListOf(value, isShort), true],
});

const FLOATING: Fields<Omit<ImageRecord, 'mediaName'>> = {
    index: [isOrderKey, true],
    x: [isFiniteNumber, true],
    y: [isFiniteNumber, true],
    width: [isFiniteNumber, true],
    height: [isFiniteNumber, true],
    angle: [isFiniteNumber, false],
};
const CHART = table<ChartRecord>({
    ...FLOATING,
    fill: [isLongText, false],
    strokeColor: [isShort, false],
    strokeWidth: [isFiniteNumber, false],
    strokeStyle: [isOneOf(STROKE_STYLES), false],
    corners: [isOneOf(CORNERS), false],
    roughness: [isFiniteNumber, false],
    seed: [isFiniteNumber, false],
    color: [isShort, false],
    axisColor: [isShort, false],
    axisWidth: [isFiniteNumber, false],
    axisStyle: [isOneOf(STROKE_STYLES), false],
    seriesFillStyle: [isOneOf(SERIES_FILL_STYLES), false],
    seriesStrokeWidth: [isFiniteNumber, false],
    specChart: [isText, true],
    specTitle: [isText, true],
    specLegend: [isText, true],
    specAxes: [isText, true],
    specPlots: [isText, true],
    specSeries: [isText, true],
    specPoints: [isText, true],
    specData: [isText, true],
});

const FIELDS: { readonly [T in Exclude<keyof Records, 'conditionalFormat' | 'chart'>]: Fields<Records[T]> } = {
    sheet: SHEET_FIELDS,
    merge: { rect: [isRect, true] },
    filter: { rect: [isRect, true] },
    filterColumn: {
        filter: [isId, true],
        column: [isColumn, true],
        condition: [(value) => isOf(value, CONDITION), false],
        rows: [(value) => isAscending(value, GRID_ROWS, (span) => span), true],
    },
    comment: { row: [isRow, true], column: [isColumn, true] },
    validation: {
        ranges: [isRuleRanges, true],
        order: [isOrderKey, true],
        rule: [isValidationRule, true],
    },
    image: { ...FLOATING, mediaName: [isMediaName, true] },
};

// How a record op's `set` is read for each type: as a whole record, or as a change of some of its fields.
type RecordKind = { readonly whole: Check; readonly change: Check };
const RECORD_KINDS: { readonly [type: string]: RecordKind } = {
    ...Object.fromEntries(
        Object.entries(FIELDS).map(([type, fields]): [string, RecordKind] => {
            const fieldTable = table<unknown>(fields);
            return [
                type,
                { whole: (value) => isOf(value, fieldTable), change: (value) => isChange(value, fieldTable) },
            ];
        }),
    ),
    // A rule changes only whole: a field of one kind of rule merged into a rule of another would leave one of neither.
    conditionalFormat: { whole: isConditionalFormat, change: () => false },
    // A reader draws nothing of a chart past the byte bound over all its parts, so a part alone holds no other bound.
    chart: {
        whole: (value) => isOf(value, CHART) && !exceedsChartSpecBytes(value),
        change: (value) => isRecord(value) && isChange(value, CHART) && !exceedsChartSpecBytes(value),
    },
};
