// Which rows a change of cells makes the painter draw again. A row missed here stays on the screen as it was, so each
// way a cell can show another cell's change has its case.

import { describe, expect, test } from 'bun:test';
import type { ConditionalFormatRecord, DefaultRuleRecord, Rect, ValidationRecord } from '@workspace/lib/sheets/ops';
import { changedRows, staleRows } from '../../../state/render/stale-rows';
import type { SheetSpec } from '../../book';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { sourceRule } from '../factories/validations';

const contextOf = (...specs: SheetSpec[]) => bookContext(workbookOf(...specs));
const cell = (row: number, column = 0): Rect => [row, column, row, column];

const colored = (ranges: Rect[], conditionName: DefaultRuleRecord['conditionName']): ConditionalFormatRecord => ({
    type: 'default',
    order: 'a0',
    look: { bg: '#ff0000' },
    conditionName,
    conditionValue: ['1'],
    ranges,
});
const scale: ConditionalFormatRecord = {
    type: 'colorGradation',
    order: 'a0',
    ranges: [[0, 0, 9, 0]],
    stops: [
        { at: 'min', color: '#ff0000' },
        { at: 'max', color: '#00ff00' },
    ],
};

describe('changedRows', () => {
    test('is the rows of the cells changed on the shown sheet, joined, and none for another sheet', () => {
        const ctx = contextOf({}, {});
        const changed = [
            ['s1', cell(4)],
            ['s1', cell(5, 9)],
            ['s2', cell(20)],
            ['s1', cell(9)],
        ] as const;
        expect(changedRows(ctx, changed)).toEqual([
            [4, 5],
            [9, 9],
        ]);
    });

    test.each<[string, ConditionalFormatRecord]>([
        ['a color scale', scale],
        ['the top values', colored([[0, 0, 9, 0]], 'top10')],
        ['the values above average', colored([[0, 0, 9, 0]], 'aboveAverage')],
        ['double values', colored([[0, 0, 9, 0]], 'duplicateValue')],
    ])('takes every range of a rule for %s, which counts the cell', (_name, rule) => {
        const ctx = contextOf({
            records: {
                conditionalFormat: {
                    f: {
                        ...rule,
                        ranges: [
                            [0, 0, 9, 0],
                            [30, 3, 31, 3],
                        ],
                    },
                },
            },
        });
        expect(changedRows(ctx, [['s1', cell(4)]])).toEqual([
            [0, 9],
            [30, 31],
        ]);
        expect(changedRows(ctx, [['s1', cell(4, 1)]])).toEqual([[4, 4]]);
    });

    test.each<[string, ConditionalFormatRecord]>([
        ['a comparison', colored([[0, 0, 9, 0]], 'greaterThan')],
        [
            'a scale between two numbers',
            {
                ...scale,
                stops: [
                    { at: { number: 0 }, color: '#ff0000' },
                    { at: { number: 1 }, color: '#00ff00' },
                ],
            },
        ],
    ])('takes one row for %s, which reads one cell', (_name, rule) => {
        const ctx = contextOf({ records: { conditionalFormat: { f: rule } } });
        expect(changedRows(ctx, [['s1', cell(4)]])).toEqual([[4, 4]]);
    });

    test('takes the cells of a list whose options changed, on whichever sheet those are', () => {
        const list = (rule: ValidationRecord['rule'], row: number): ValidationRecord => ({
            order: 'a0',
            ranges: [cell(row, 2)],
            rule,
        });
        const validation = { a: list(sourceRule('s2', [0, 0, 5, 0]), 12), b: list(sourceRule('s1', [0, 5, 5, 5]), 14) };
        const ctx = contextOf({ records: { validation } }, {});
        expect(changedRows(ctx, [['s2', cell(3)]])).toEqual([[12, 12]]);
        expect(changedRows(ctx, [['s1', cell(3, 5)]])).toEqual([
            [3, 3],
            [14, 14],
        ]);
        expect(changedRows(ctx, [['s2', cell(8)]])).toEqual([]);
    });
});

// Rows are 20 px high, so a view of 200 px from the top shows rows 0 to 10.
describe('staleRows', () => {
    test('is a changed row and the ones its borders reach into, cut to the view', () => {
        const ctx = contextOf({});
        expect(staleRows(ctx, [[4, 4]], 0, 200)).toEqual([[3, 5]]);
        expect(staleRows(ctx, [[0, 0]], 0, 200)).toEqual([[0, 1]]);
        expect(staleRows(ctx, [[40, 41]], 0, 200)).toEqual([]);
        expect(staleRows(ctx, [[40, 41]], 780, 200)).toEqual([[39, 42]]);
    });

    test('reaches past rows too low to hold a border', () => {
        const ctx = contextOf({ rows: [[[3, 3], { size: 1 }]] });
        expect(staleRows(ctx, [[4, 4]], 0, 200)).toEqual([[2, 5]]);
    });

    test('takes the whole of a merge it meets, and of one that meets', () => {
        const ctx = contextOf({ merges: ['A5:A7', 'C7:C9'] });
        // Row 3 changed: row 4 beside it lies in the first merge, whose last row lies in the second.
        expect(staleRows(ctx, [[3, 3]], 0, 400)).toEqual([[2, 8]]);
    });

    test('names no row past the end of the grid', () => {
        const ctx = contextOf({});
        const last = ctx.visibledatarow.length - 1;
        expect(staleRows(ctx, [[last, last]], last * 20 - 100, 200)).toEqual([[last - 1, last]]);
        expect(staleRows(ctx, [[last + 5, last + 9]], last * 20 - 100, 200)).toEqual([]);
    });
});
