// The current region: a block grows to the cells that show something around it, a corner touch included, until a row
// and a column of empty cells close it on every side. Growing the whole height of a long table reads each cell a few
// times, not once per row.

import { describe, expect, spyOn, test } from 'bun:test';
import { toA1 } from '../../engine/a1-notation';
import { Sheet } from '../../engine/book/handle';
import { regionAround } from '../../engine/region';
import { reader, workbookOf } from '../book';

function sheetOf(rows: readonly (readonly (string | number)[])[]): Sheet {
    const cells = Object.fromEntries(
        rows.flatMap((row, r) => row.flatMap((value, c) => (value === '' ? [] : [[toA1(r, c), value]]))),
    );
    const sheet = reader(workbookOf({ cells })).sheet('s1');
    if (!sheet) throw new Error('no sheet');
    return sheet;
}

//      A    B    C    D
// 1         a    b
// 2         1
// 3                   x
// 4
// 5    far
const blocks = sheetOf([['', 'a', 'b'], ['', 1], ['', '', '', 'x'], [], ['far']]);

describe('regionAround', () => {
    test('a cell grows to its block, through a cell that touches it only at a corner', () => {
        expect(regionAround(blocks, [0, 1, 0, 1])).toEqual([0, 1, 2, 3]);
    });

    test('a block grows from a rectangle', () => {
        expect(regionAround(blocks, [1, 1, 1, 2])).toEqual([0, 1, 2, 3]);
    });

    test('an empty row and column close the block', () => {
        expect(regionAround(blocks, [4, 0, 4, 0])).toEqual([4, 0, 4, 0]);
    });

    test('a corner a side edge reaches grows the bottom on the next turn', () => {
        const right = sheetOf([
            ['a', 'b'],
            ['', '', 'c'],
        ]);
        const left = sheetOf([['', 'b', 'a'], ['c']]);
        expect(regionAround(right, [0, 0, 0, 0])).toEqual([0, 0, 1, 2]);
        expect(regionAround(left, [0, 2, 0, 2])).toEqual([0, 0, 1, 2]);
    });

    // With room for one step, the top edge takes it, so the cell above and to the left counts on the top edge itself.
    test('the top edge grows through a corner touch before a side edge does', () => {
        const corner = sheetOf([['x'], ['', 'a']]);
        const oneStep = ([top, left, bottom, right]: readonly number[]) => bottom - top + right - left < 1;
        expect(regionAround(corner, [1, 1, 1, 1], oneStep)).toEqual([0, 1, 1, 1]);
    });

    test('room stops the growth', () => {
        expect(regionAround(blocks, [0, 1, 0, 1], ([top, , bottom]) => bottom - top < 1)).toEqual([0, 1, 1, 1]);
    });

    test('a 10,000-row table grows to its full height in linear reads', () => {
        const rows = Array.from({ length: 10_000 }, (_, r) => Array.from({ length: 5 }, (_, c) => r * c + 1));
        const tall = sheetOf(rows);
        const displays = spyOn(Sheet.prototype, 'display');
        try {
            expect(regionAround(tall, [3, 2, 3, 2])).toEqual([0, 0, 9_999, 4]);
            expect(displays.mock.calls.length).toBeLessThan(4 * rows.length * 7);
        } finally {
            displays.mockRestore();
        }
    });
});
