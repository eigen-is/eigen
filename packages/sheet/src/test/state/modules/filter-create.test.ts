// Create filter grows to the data, as Google Sheets does: a single cell takes the table around it, a selection of one
// row is a header that takes the table's rows below it, and a taller selection is filtered as selected. The menu's
// value list and the sort then read the rows under the header.

import { describe, expect, test } from 'bun:test';
import type { Cell } from '../../../engine/types';
import type { Context } from '../../../state/context';
import { createFilter, getFilterColumnValues, sortFilterRange } from '../../../state/modules/filter';
import { contextFactory, editInPlace } from '../factories/context';

const ROWS = 8;
const COLUMNS = 6;

// A sheet of 8 rows and 6 columns holding the cells given by row, '' for an empty one, its one cell selected.
function sheetOf(rows: readonly (readonly (string | number)[])[], rowhidden: Record<string, number> = {}): Context {
    const data = Array.from({ length: ROWS }, (_, r) =>
        Array.from({ length: COLUMNS }, (_, c): Cell | null => {
            const v = rows[r]?.[c] ?? '';
            return v === '' ? null : { v, m: String(v) };
        }),
    );
    return contextFactory({
        sheets: [{ name: 'sheet', id: 'id_1', order: 0, data, config: { rowhidden } }],
        visibledatarow: Array.from({ length: ROWS }, (_, r) => 20 * (r + 1)),
        visibledatacolumn: Array.from({ length: COLUMNS }, (_, c) => 74 * (c + 1)),
    }) as Context;
}

function filterFrom(ctx: Context, row: [number, number], column: [number, number]) {
    ctx.selections = [{ row, column, row_focus: row[0], column_focus: column[0] }];
    editInPlace(ctx, (draft) => createFilter(draft));
    const range = ctx.sheets[0].filterRange;
    return range && { row: range.row, column: range.column };
}

//      A    B       C     D
// 1
// 2         Name    Qty   Note
// 3         pear    3     x
// 4         apple   1
// 5         fig     2     z
// 6
// 7                       far
const TABLE = [
    [],
    ['', 'Name', 'Qty', 'Note'],
    ['', 'pear', 3, 'x'],
    ['', 'apple', 1],
    ['', 'fig', 2, 'z'],
    [],
    ['', '', '', 'far'],
];
const WHOLE = { row: [1, 4], column: [1, 3] };

describe('Create filter on a single cell', () => {
    test('a cell inside the table takes the whole table', () => {
        expect(filterFrom(sheetOf(TABLE), [2, 2], [2, 2])).toEqual(WHOLE);
    });

    test('a cell in the header row takes the whole table', () => {
        expect(filterFrom(sheetOf(TABLE), [1, 1], [3, 3])).toEqual(WHOLE);
    });

    test('a cell in the last row takes the whole table', () => {
        expect(filterFrom(sheetOf(TABLE), [4, 4], [1, 1])).toEqual(WHOLE);
    });

    test('the selection becomes the filter range', () => {
        const ctx = sheetOf(TABLE);
        filterFrom(ctx, [2, 2], [2, 2]);
        expect(ctx.selections?.map(({ row, column }) => ({ row, column }))).toEqual([WHOLE]);
    });

    test('a blank row ends the table, and data past it stays out', () => {
        expect(filterFrom(sheetOf(TABLE), [4, 4], [3, 3])).toEqual(WHOLE);
    });

    test('a row hidden by hand is part of the table', () => {
        expect(filterFrom(sheetOf(TABLE, { 3: 0 }), [1, 1], [1, 1])).toEqual(WHOLE);
    });

    test("a table that reaches the grid's last row takes it", () => {
        const low = [[], [], [], [], [], ['', 'Name', 'Qty'], ['', 'pear', 3], ['', 'fig', 2]];
        expect(filterFrom(sheetOf(low), [5, 5], [1, 1])).toEqual({ row: [5, 7], column: [1, 2] });
    });

    test("a table that reaches the grid's last column takes it", () => {
        const right = [[], ['', '', '', '', 'Name', 'Qty'], ['', '', '', '', 'pear', 3]];
        expect(filterFrom(sheetOf(right), [2, 2], [5, 5])).toEqual({ row: [1, 2], column: [4, 5] });
    });

    test('an empty cell with nothing around it filters itself', () => {
        expect(filterFrom(sheetOf(TABLE), [7, 7], [0, 0])).toEqual({ row: [7, 7], column: [0, 0] });
    });
});

describe('Create filter on one row', () => {
    // A title sits right above the header, so the table grows up too; the filter starts at the selected row.
    const TITLED = [['', 'Fruit'], ...TABLE.slice(1)];

    test('the selected row is the header and takes the rows of its table below it, in the selected columns', () => {
        expect(filterFrom(sheetOf(TITLED), [1, 1], [2, 3])).toEqual({ row: [1, 4], column: [2, 3] });
    });

    test('a header with nothing below it stays one row', () => {
        expect(filterFrom(sheetOf(TABLE), [6, 6], [0, 3])).toEqual({ row: [6, 6], column: [0, 3] });
    });
});

test('a selection of two rows is filtered as selected', () => {
    expect(filterFrom(sheetOf(TABLE), [2, 3], [1, 2])).toEqual({ row: [2, 3], column: [1, 2] });
});

describe('a filter made from one cell', () => {
    test("lists its column's values and sorts its rows", () => {
        const ctx = sheetOf(TABLE);
        const range = filterFrom(ctx, [2, 2], [1, 1]);
        if (!range) throw new Error('no filter');
        const [top, bottom] = range.row;
        const { values } = getFilterColumnValues(ctx, 1, top, bottom);
        expect(values.map(({ text }) => text)).toEqual(['pear', 'apple', 'fig']);

        editInPlace(ctx, (draft) => {
            sortFilterRange(draft, top, 1, bottom, 3, 1, true);
        });
        expect(ctx.sheets[0].data?.slice(1, 5).map((row) => row[1]?.v)).toEqual(['Name', 'apple', 'fig', 'pear']);
        expect(ctx.sheets[0].data?.slice(1, 5).map((row) => row[2]?.v)).toEqual(['Qty', 1, 2, 3]);
    });
});
