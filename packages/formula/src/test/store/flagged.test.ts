import { describe, expect, test } from 'bun:test';
import { editOf } from '../../edit/map';
import { Column, SETTLED } from '../../store/column';
import { StringTable } from '../../store/strings';
import { GRID_ROWS } from '../../text/a1';
import { ShapeTable } from '../../text/shapes';
import { random, spanFault } from './support';

// The spans a column keeps its pending rows in, through flags, walks, line edits and rows taken from a column.
// SPANS is the most spans a column keeps (`SPANS` in the store).

const SPANS = 128;

// What a sheet counts, with a shape table that holds shape 1, the formula every row holds.
function countsOf() {
    const shapes = new ShapeTable();
    shapes.intern('=1', () => undefined);
    return { pending: 0, totals: { host: 0, computed: 0 }, strings: new StringTable(), shapes };
}

function columnOf(rows: number, pending: readonly number[]): Column {
    const column = new Column(rows, countsOf());
    column.fillShape(0, rows - 1, 1);
    for (const row of pending) column.flagRows(row, row);
    return column;
}

// The first pending row from `from` up to `end` as the flags say it, or `end`.
function firstPending(column: Column, from: number, end: number): number {
    let row = from;
    while (row < end && column.kind[row] <= SETTLED) row += 1;
    return Math.max(from, Math.min(row, end));
}

const flaggedOf = (column: Column) => column['flagged'];

const rowsEdit = (insert: boolean, spans: readonly (readonly [number, number])[]) => editOf(insert, spans, GRID_ROWS);

describe('a column keeps the spans of rows that may hold a pending cell', () => {
    test('rows flagged side by side are one span, rows apart are two, and the row between joins them', () => {
        const column = columnOf(20, [3, 4, 5]);
        expect(flaggedOf(column)).toEqual([3, 6]);
        column.flagRows(9, 9);
        column.flagRows(8, 8);
        expect(flaggedOf(column)).toEqual([3, 6, 8, 10]);
        column.flagRows(2, 2);
        column.flagRows(4, 4);
        expect(flaggedOf(column)).toEqual([2, 6, 8, 10]);
        column.flagRows(7, 7);
        column.flagRows(6, 6);
        expect(flaggedOf(column)).toEqual([2, 10]);
        column.flagRows(15, 15);
        column.flagRows(12, 12);
        column.flagRows(0, 0);
        expect(flaggedOf(column)).toEqual([0, 1, 2, 10, 12, 13, 15, 16]);
        column.flagRows(11, 11);
        column.flagRows(10, 10);
        column.flagRows(1, 1);
        expect(flaggedOf(column)).toEqual([0, 13, 15, 16]);
        const apart = columnOf(20, [3, 4, 5, 12, 7]);
        expect(flaggedOf(apart)).toEqual([3, 6, 7, 8, 12, 13]);
        expect(apart.pendingFrom(6, 20)).toBe(7);
        expect(flaggedOf(apart)).toEqual([3, 6, 7, 8, 12, 13]);
    });

    test('the first flag after the last pending cell was computed starts the spans again', () => {
        const column = columnOf(20, [3, 4]);
        column.computed(3);
        column.computed(4);
        expect(flaggedOf(column)).toEqual([3, 5]);
        column.flagRows(9, 9);
        expect(flaggedOf(column)).toEqual([9, 10]);
    });

    test('a walk gives the pending rows in order and takes the rows it passed out of the spans', () => {
        const column = columnOf(30, [2, 3, 4, 10, 11, 20]);
        column.computed(2);
        column.computed(10);
        expect(column.pendingFrom(0, 30)).toBe(3);
        expect(flaggedOf(column)).toEqual([3, 5, 10, 12, 20, 21]);
        column.computed(3);
        column.computed(4);
        expect(column.pendingFrom(3, 30)).toBe(11);
        expect(flaggedOf(column)).toEqual([11, 12, 20, 21]);
        expect(column.pendingFrom(12, 30)).toBe(20);
        expect(column.pendingFrom(12, 20)).toBe(20);
        expect(column.pendingFrom(21, 30)).toBe(30);
        expect(column.pendingFrom(25, 20)).toBe(20);
        expect(flaggedOf(column)).toEqual([11, 12, 20, 21]);
        column.computed(11);
        column.computed(20);
        expect(column.pendingFrom(0, 30)).toBe(30);
    });

    test('a walk that starts or ends inside a span takes out only the rows it read', () => {
        const rows = Array.from({ length: 20 }, (_, row) => row);
        const column = columnOf(20, rows);
        for (const row of rows) if (row !== 0 && row !== 12 && row !== 19) column.computed(row);
        expect(column.pendingFrom(5, 10)).toBe(10);
        expect(flaggedOf(column)).toEqual([0, 5, 10, 20]);
        expect(column.pendingFrom(11, 20)).toBe(12);
        expect(flaggedOf(column)).toEqual([0, 5, 10, 11, 12, 20]);
        expect(column.pendingFrom(13, 20)).toBe(19);
        expect(flaggedOf(column)).toEqual([0, 5, 10, 11, 12, 13, 19, 20]);
        expect(column.pendingFrom(3, 11)).toBe(11);
        expect(flaggedOf(column)).toEqual([0, 3, 12, 13, 19, 20]);
        expect(column.pendingFrom(0, 20)).toBe(0);
        expect(column.pendingFrom(1, 20)).toBe(12);
        expect(flaggedOf(column)).toEqual([0, 1, 12, 13, 19, 20]);
    });

    test('inserted rows push the spans below them down and widen a span they part', () => {
        const column = columnOf(30, [2, 3, 4, 10, 11, 20]);
        column.insertRows(rowsEdit(true, [[10, 11]]));
        expect(flaggedOf(column)).toEqual([2, 5, 12, 14, 22, 23]);
        column.insertRows(rowsEdit(true, [[3, 3]]));
        expect(flaggedOf(column)).toEqual([2, 6, 13, 15, 23, 24]);
        column.insertRows(
            rowsEdit(true, [
                [0, 0],
                [7, 8],
                [16, 16],
                [40, 41],
            ]),
        );
        expect(flaggedOf(column)).toEqual([3, 7, 17, 19, 27, 28]);
        expect(spanFault(column)).toBeNull();
    });

    test('deleted rows close the spans up: a span with no row left goes, and two that meet are one', () => {
        const column = columnOf(30, [2, 3, 4, 10, 11, 20, 25]);
        column.deleteRows(rowsEdit(false, [[5, 9]]));
        expect(flaggedOf(column)).toEqual([2, 7, 15, 16, 20, 21]);
        column.deleteRows(
            rowsEdit(false, [
                [0, 2],
                [15, 15],
                [18, 19],
            ]),
        );
        expect(flaggedOf(column)).toEqual([0, 4, 14, 15]);
        expect(spanFault(column)).toBeNull();
        column.deleteRows(rowsEdit(false, [[3, 3]]));
        column.insertRows(rowsEdit(true, [[3, 3]]));
        expect(flaggedOf(column)).toEqual([0, 3, 14, 15]);
        expect(spanFault(column)).toBeNull();
    });

    test('rows taken into a column with no cell pending start the spans again', () => {
        const column = columnOf(1000, []);
        for (let row = 0; row < 600; row += 4) column.flagRows(row, row);
        for (let row = 0; row < 600; row += 4) column.computed(row);
        column.take(columnOf(1, [0]), 0, 900, 1);
        expect([column.pending, flaggedOf(column)]).toEqual([1, [900, 901]]);
    });

    test('a run flagged on from the last span lengthens it, and one over flagged rows counts only the new', () => {
        const column = columnOf(40, [2, 3, 10, 11]);
        column.flagRows(12, 20);
        expect([column.pending, flaggedOf(column)]).toEqual([13, [2, 4, 10, 21]]);
        column.flagRows(0, 30);
        expect([column.pending, flaggedOf(column)]).toEqual([31, [0, 31]]);
        column.flagRows(5, 8);
        expect([column.pending, flaggedOf(column)]).toEqual([31, [0, 31]]);
        expect(spanFault(column)).toBeNull();
    });

    test('rows taken from a column come in one span when one of them is pending, and in none when none is', () => {
        const source = columnOf(30, [4, 5]);
        const column = columnOf(30, [20]);
        column.take(source, 10, 0, 4);
        expect(flaggedOf(column)).toEqual([20, 21]);
        column.take(source, 3, 8, 6);
        expect(flaggedOf(column)).toEqual([8, 14, 20, 21]);
        expect(column.pending).toBe(3);
        column.take(column, 9, 17, 4);
        expect(flaggedOf(column)).toEqual([8, 14, 17, 21]);
        expect(column.pending).toBe(4);
        expect(spanFault(column)).toBeNull();
    });
});

describe('a column keeps no more spans than its most', () => {
    const everyOther = (rows: number) => Array.from({ length: rows >> 1 }, (_, i) => 2 * i);

    test('a row flagged outside the spans when all are in use joins the span below it, or the last one', () => {
        const column = columnOf(4 * SPANS, everyOther(4 * SPANS));
        expect(flaggedOf(column).length).toBe(2 * SPANS);
        expect(flaggedOf(column).slice(-4)).toEqual([2 * SPANS - 4, 2 * SPANS - 3, 2 * SPANS - 2, 4 * SPANS - 1]);
        expect(spanFault(column)).toBeNull();
        const apart = columnOf(
            4 * SPANS,
            everyOther(2 * SPANS).map((row) => row + 2 * SPANS),
        );
        expect(flaggedOf(apart).length).toBe(2 * SPANS);
        apart.flagRows(5, 5);
        expect(flaggedOf(apart).slice(0, 4)).toEqual([5, 2 * SPANS + 1, 2 * SPANS + 2, 2 * SPANS + 3]);
        expect(flaggedOf(apart).length).toBe(2 * SPANS);
        expect(spanFault(apart)).toBeNull();
    });

    test('a walk parts no span when all are in use, and still gives every pending row in order', () => {
        const column = columnOf(4 * SPANS, everyOther(4 * SPANS));
        const last = [2 * SPANS - 2, 4 * SPANS - 1];
        expect(column.pendingFrom(3 * SPANS + 1, 3 * SPANS + 2)).toBe(3 * SPANS + 2);
        expect(flaggedOf(column).slice(-2)).toEqual(last);
        const found: number[] = [];
        for (let row = column.pendingFrom(0, column.length); row < column.length; ) {
            found.push(row);
            column.computed(row);
            row = column.pendingFrom(row, column.length);
            expect(spanFault(column)).toBeNull();
        }
        expect(found).toEqual(everyOther(4 * SPANS));
        expect(column.pending).toBe(0);
    });

    test('with a span to spare the same walk parts the span', () => {
        const column = columnOf(4 * SPANS, everyOther(4 * SPANS - 4));
        column.computed(0);
        expect(column.pendingFrom(0, 1)).toBe(1);
        expect(flaggedOf(column).length).toBe(2 * SPANS - 2);
        expect(column.pendingFrom(3 * SPANS + 1, 3 * SPANS + 2)).toBe(3 * SPANS + 2);
        expect(flaggedOf(column).slice(-4)).toEqual([2 * SPANS - 2, 3 * SPANS + 1, 3 * SPANS + 2, 4 * SPANS - 5]);
    });
});

describe('through any flags, walks, line edits and taken rows', () => {
    test('every pending row lies in a span, the spans are well formed, and a walk finds the first pending row', () => {
        const next = random(11);
        const pick = (n: number) => Math.floor(next() * n);
        const counts = { full: 0, parted: 0, walks: 0, edits: 0, taken: 0 };
        for (let run = 0; run < 300; run += 1) {
            // A long column meets the most spans, a short one meets every edge of a span.
            const rows = run % 3 === 0 ? 8 * SPANS : 24;
            const sheet = countsOf();
            const column = new Column(rows, sheet);
            const other = new Column(rows, sheet);
            for (const held of [column, other]) held.fillShape(0, rows - 1, 1);
            for (let step = 0; step < 200; step += 1) {
                const drawn = pick(12);
                const row = pick(Math.max(1, column.length));
                const where = `run ${run} step ${step} draw ${drawn}`;
                if (column.length === 0) {
                    column.reach(rows - 1);
                    column.fillShape(0, rows - 1, 1);
                } else if (drawn < 3) {
                    // Rows or runs of rows apart, or a block from its top down.
                    const stride = 1 + pick(3);
                    const bottom = Math.min(column.length, row + pick(rows));
                    for (let at = row; at < bottom; at += stride) {
                        column.flagRows(at, Math.min(column.length - 1, at + pick(2 * stride)));
                    }
                } else if (drawn === 3) {
                    for (let at = pick(8); at < other.length; at += 1 + pick(8)) other.flagRows(at, at);
                } else if (drawn === 4) {
                    const bottom = Math.min(column.length, row + pick(8));
                    for (let at = row; at < bottom; at += 1) column.settle(at);
                } else if (drawn < 7) {
                    const spans: [number, number][] = [];
                    const count = 1 + pick(3);
                    for (let first = row; spans.length < count; first += 5 + pick(6)) {
                        spans.push([first, first + pick(3)]);
                    }
                    if (drawn === 5) column.insertRows(rowsEdit(true, spans));
                    else column.deleteRows(rowsEdit(false, spans));
                    counts.edits += 1;
                } else if (drawn === 7) {
                    const source = [column, other, undefined][pick(3)];
                    column.take(source, pick(rows), row, 1 + pick(rows >> 1));
                    counts.taken += 1;
                } else if (drawn === 8) {
                    column.clearRows(row, row + 1 + pick(6));
                } else if (drawn < 11) {
                    // The read of an area: what it finds is computed, or stays pending and is passed.
                    const end = Math.min(column.length, row + 1 + pick(rows));
                    const before = flaggedOf(column).length;
                    let at = column.pendingFrom(row, end);
                    expect([where, at]).toEqual([where, firstPending(column, row, end)]);
                    while (at < end) {
                        const passed = pick(4) === 0;
                        if (!passed) column.computed(at);
                        const from = passed ? at + 1 : at;
                        const found = column.pendingFrom(from, end);
                        expect([where, found]).toEqual([where, firstPending(column, from, end)]);
                        at = found;
                    }
                    if (flaggedOf(column).length > before) counts.parted += 1;
                    counts.walks += 1;
                } else {
                    // A pass: every pending row once, in order, and none left.
                    const pending = column.pending;
                    let found = 0;
                    for (let at = column.pendingFrom(0, column.length); at < column.length; found += 1) {
                        column.computed(at);
                        at = column.pendingFrom(at, column.length);
                    }
                    expect([where, found, column.pending]).toEqual([where, pending, 0]);
                }
                if (flaggedOf(column).length === 2 * SPANS) counts.full += 1;
                for (const held of [column, other]) {
                    const fault = spanFault(held);
                    if (fault !== null) throw new Error(`${where}: ${fault}`);
                    expect([where, flaggedOf(held).length <= 2 * SPANS]).toEqual([where, true]);
                }
            }
        }
        console.log(JSON.stringify(counts));
        expect(counts.full).toBeGreaterThan(30);
        expect(counts.parted).toBeGreaterThan(200);
        expect(counts.walks).toBeGreaterThan(5000);
        expect(counts.edits).toBeGreaterThan(5000);
        expect(counts.taken).toBeGreaterThan(2000);
    });
});
