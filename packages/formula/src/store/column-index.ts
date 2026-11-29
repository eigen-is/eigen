// The index of one column for exact lookups, criteria, comparisons and ranks: for every value the rows that hold
// it, in ascending order, where the column holds an error and where it is empty, and its numbers and its texts in
// spreadsheet order. It is worked out from the column's cells alone and is true for one version of the column.
// Each part is built when it is asked for, the sorted numbers at the first ask of a version and every other part
// at its second, so a part nothing asks costs nothing. After any change to the column the next ask starts over.

import { compare15, round15 } from '../values/precision';
import { compareText } from '../values/text-order';
import type { Column } from './column';
import { CellKind, KIND_MASK } from './column';
import type { StringTable } from './strings';

type Rows = Map<number, number[]>;

// The texts of a column in spreadsheet order: the id of each distinct key, and before each how many cells hold a
// key that comes before it, with the count of all text cells last.
type TextOrder = { readonly keys: Int32Array; readonly before: Int32Array };

const NO_ROWS: readonly number[] = Object.freeze([]);

// The numbers of an empty column, which may be the sheet's shared one and takes no index.
const NO_NUMBERS = new Float64Array(0);

// A part for each kind of cell, and one each for the 0 and the "" a blank equals, asked while the column's map of
// numbers or of texts is not built: a comparison with a blank builds no map of every value the column holds.
const ZERO = 5;
const NO_TEXT = 6;

export class ColumnIndex {
    private readonly version: number;
    // Of each part the rows by key: undefined before its first ask, null after it, until its second builds it.
    private readonly parts: (Rows | null | undefined)[] = [];
    // The numbers of the number cells, ascending, once asked for.
    private sorted: Float64Array | null = null;
    // The keys of the text cells in order: undefined before its first ask, null after it, until its second builds it.
    private texts: TextOrder | null | undefined;

    private constructor(version: number) {
        this.version = version;
    }

    private static of(column: Column): ColumnIndex {
        let { index } = column;
        if (index === null || index.version !== column.version) {
            index = new ColumnIndex(column.version);
            column.index = index;
        }
        return index;
    }

    // The numbers the column's number cells hold, ascending: for a rank, a k-th value or a count above or below.
    // Built at the first ask, since sorting them costs about what one answer read from the cells does.
    public static numbers(column: Column): Float64Array {
        if (column.length === 0) return NO_NUMBERS;
        const index = ColumnIndex.of(column);
        index.sorted ??= sortedNumbers(column);
        return index.sorted;
    }

    // The keys of the column's text cells in spreadsheet order. Null on its first ask of a version, as a list of
    // rows is, and for an empty column: the caller reads the cells itself.
    public static texts(column: Column, strings: StringTable): TextOrder | null {
        if (column.length === 0) return null;
        const index = ColumnIndex.of(column);
        if (index.texts === undefined) index.texts = null;
        else index.texts ??= textOrder(column, strings);
        return index.texts;
    }

    // The rows whose cell equals a number, a text given by the id of its upper-cased form or a boolean given as 0 or
    // 1, and the rows that hold an error. Of the empty cells, each stretch as its first row and the row after it.
    // Null on the first ask of its part at a version: the caller reads the cells itself.
    public static rows(
        column: Column,
        strings: StringTable,
        kind: number,
        num: number,
        ref: number,
    ): readonly number[] | null {
        // An empty column holds no key, and may be the sheet's shared one, which takes no index. A text no cell
        // holds has no id.
        if (column.length === 0 || (kind === CellKind.Text && ref < 0)) return NO_ROWS;
        const index = ColumnIndex.of(column);
        const key =
            kind === CellKind.Number ? numberKey(num) : kind === CellKind.Text || kind === CellKind.Boolean ? ref : 0;
        const parts = index.parts;
        const part =
            kind === CellKind.Number && key === 0 && !parts[kind]
                ? ZERO
                : kind === CellKind.Text && !parts[kind] && ref === strings.find('')
                  ? NO_TEXT
                  : kind;
        let rows = parts[part];
        if (rows === undefined) {
            parts[part] = null;
            return null;
        }
        if (rows === null) {
            if (kind === CellKind.Number) rows = numberRows(column, strings, part === ZERO ? 0 : null);
            else if (kind === CellKind.Text) rows = textRows(column, strings, part === NO_TEXT ? ref : null);
            else if (kind === CellKind.Boolean) rows = booleanRows(column);
            else
                rows = new Map([
                    [0, kind === CellKind.Error ? errorRows(column) : emptyStretches(column, 0, column.length)],
                ]);
            parts[part] = rows;
        }
        return rows.get(key) ?? NO_ROWS;
    }
}

// Numbers that are equal on 15 digits share one key.
function numberKey(number: number): number {
    return Number.isInteger(number) && Math.abs(number) < 1e15 ? number : round15(number);
}

function add(rows: Rows, key: number, row: number): void {
    const known = rows.get(key);
    if (known === undefined) rows.set(key, [row]);
    else known.push(row);
}

// The number cells by their key, together with the text cells that read as that number: a criterion counts those,
// a lookup skips them. With `only`, those of that key alone.
function numberRows(column: Column, strings: StringTable, only: number | null): Rows {
    const { kind, num, ref, length } = column;
    const rows: Rows = new Map();
    for (let row = 0; row < length; row += 1) {
        const held = kind[row] & KIND_MASK;
        const read = held === CellKind.Number ? num[row] : held === CellKind.Text ? strings.number(ref[row]) : null;
        if (read === null) continue;
        const key = numberKey(read);
        if (only === null || key === only) add(rows, key, row);
    }
    return rows;
}

// The text cells by the id of their upper-cased form. With `only`, those of that id alone.
function textRows(column: Column, strings: StringTable, only: number | null): Rows {
    const { kind, ref, length } = column;
    const rows: Rows = new Map();
    for (let row = 0; row < length; row += 1) {
        if ((kind[row] & KIND_MASK) !== CellKind.Text) continue;
        const key = strings.upper(ref[row]);
        if (only === null || key === only) add(rows, key, row);
    }
    return rows;
}

// The cells that hold FALSE, under 0, and those that hold TRUE, under 1.
function booleanRows(column: Column): Rows {
    const { kind, ref, length } = column;
    const rows: Rows = new Map();
    for (let row = 0; row < length; row += 1) {
        if ((kind[row] & KIND_MASK) === CellKind.Boolean) add(rows, ref[row], row);
    }
    return rows;
}

// The cells that hold an error.
function errorRows(column: Column): number[] {
    const { kind, length } = column;
    const rows: number[] = [];
    for (let row = 0; row < length; row += 1) if ((kind[row] & KIND_MASK) === CellKind.Error) rows.push(row);
    return rows;
}

// The stretches of empty cells among the rows from `from` up to `to`: of each its first row, then the row after it.
export function emptyStretches(column: Column, from: number, to: number): number[] {
    const { kind } = column;
    const edges: number[] = [];
    for (let row = from; row < to; row += 1) {
        if (((kind[row] & KIND_MASK) === CellKind.Empty) !== (edges.length % 2 === 1)) edges.push(row);
    }
    if (edges.length % 2 === 1) edges.push(to);
    return edges;
}

// Where the first of these ascending rows that is not above `row` sits in the list.
export function firstFrom(rows: readonly number[], row: number): number {
    let low = 0;
    let high = rows.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (rows[middle] < row) low = middle + 1;
        else high = middle;
    }
    return low;
}

function sortedNumbers(column: Column): Float64Array {
    const { kind, num, length } = column;
    let count = 0;
    for (let row = 0; row < length; row += 1) if ((kind[row] & KIND_MASK) === CellKind.Number) count += 1;
    const sorted = new Float64Array(count);
    for (let row = 0, at = 0; at < count; row += 1)
        if ((kind[row] & KIND_MASK) === CellKind.Number) sorted[at++] = num[row];
    return sorted.sort();
}

function textOrder(column: Column, strings: StringTable): TextOrder {
    const { kind, ref, length } = column;
    let count = 0;
    for (let row = 0; row < length; row += 1) if ((kind[row] & KIND_MASK) === CellKind.Text) count += 1;
    // The key of every text cell, equal ones side by side, then each distinct key once with its cells counted.
    const held = new Int32Array(count);
    for (let row = 0, at = 0; at < count; row += 1) {
        if ((kind[row] & KIND_MASK) === CellKind.Text) held[at++] = strings.upper(ref[row]);
    }
    held.sort();
    const found: number[] = [];
    const cells: number[] = [];
    for (let at = 0; at < count; at += 1) {
        if (at === 0 || held[at] !== held[at - 1]) cells[found.push(held[at]) - 1] = 0;
        cells[found.length - 1] += 1;
    }
    const places = found.map((_, place) => place);
    places.sort((a, b) => compareText(strings.text(found[a]), strings.text(found[b])));
    const keys = new Int32Array(places.length);
    const before = new Int32Array(places.length + 1);
    for (const [at, place] of places.entries()) {
        keys[at] = found[place];
        before[at + 1] = before[at] + cells[place];
    }
    return { keys, before };
}

// How many of the ascending numbers come before `key` in the 15 digits a comparison reads, and with `orEqual` the
// ones equal to it too.
export function numbersBefore(sorted: Float64Array, key: number, orEqual: boolean): number {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        const order = compare15(sorted[middle], key);
        if (order < 0 || (orEqual && order === 0)) low = middle + 1;
        else high = middle;
    }
    return low;
}

// How many text cells of the order hold a key that comes before `key`, and with `orEqual` the ones that hold it too.
export function textsBefore(texts: TextOrder, strings: StringTable, key: string, orEqual: boolean): number {
    const { keys, before } = texts;
    let low = 0;
    let high = keys.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        const order = compareText(strings.text(keys[middle]), key);
        if (order < 0 || (orEqual && order === 0)) low = middle + 1;
        else high = middle;
    }
    return before[low];
}
