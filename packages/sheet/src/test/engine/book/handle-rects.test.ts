// The reads a paint makes once over the rectangle it shows: the rules with a range in it and the comments on its
// cells. A rule or a comment on the rectangle's edge counts, one just past it does not, and each sheet reads its own.

import { describe, expect, test } from 'bun:test';
import { GRID_ROWS } from '@workspace/formula/text';
import type { ConditionalFormatRecord, Rect, ValidationRecord } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../../engine/book/handle';
import { cellsOf } from '../../../engine/book/handle';
import { workbookOf } from '../../book';

const LAST_ROW = GRID_ROWS - 1;
const TICK = { type: 'checkbox', type2: '', value1: 'TRUE', value2: 'FALSE' };

const validation = (order: string, ...ranges: Rect[]): ValidationRecord => ({ ranges, order, rule: TICK });
const format = (order: string, ...ranges: Rect[]): ConditionalFormatRecord => ({
    type: 'dataBar',
    ranges,
    order,
    format: ['#ff0000'],
});

// Ids as the bridge gives them: scoped by their sheet on every sheet, so two sheets each hold a `format-1`.
const book = cellsOf(
    workbookOf(
        {
            records: {
                validation: {
                    's1/late': validation('a2', [3, 3, 3, 3]),
                    's1/split': validation('a1', [0, 0, 0, 0], [10, 10, 12, 12]),
                    's1/column': validation('a0', [0, 1, LAST_ROW, 1]),
                },
                conditionalFormat: { 's1/format-1': format('a0', [2, 2, 4, 4]) },
                comment: { c1: { row: 0, column: 0 }, c3: { row: 5, column: 5 }, c2: { row: 5, column: 5 } },
            },
        },
        {
            records: {
                validation: { 's2/late': validation('a0', [0, 0, 9, 9]) },
                conditionalFormat: { 's2/format-1': format('a0', [0, 0, 0, 0]) },
                comment: { c4: { row: 1, column: 1 } },
            },
        },
    ),
);

function sheet(id: string): Sheet {
    const found = book.sheet(id);
    if (!found) throw new Error(`No sheet ${id}`);
    return found;
}

describe('engine/book/handle — rulesIn', () => {
    test('the rules with a range in the rectangle, in rule order, each with the ranges in it only', () => {
        const found = sheet('s1').rulesIn('validation', [0, 0, 5, 5]);
        expect(found.map(({ id, ranges }) => [id, ranges])).toEqual([
            ['s1/column', [[0, 1, LAST_ROW, 1]]],
            ['s1/split', [[0, 0, 0, 0]]],
            ['s1/late', [[3, 3, 3, 3]]],
        ]);
        expect(sheet('s1').records('validation').get('s1/split')).toBe(found[1].rule);
    });

    test('a range on the rectangle’s edge is in it, one a line past is not', () => {
        const ids = (rect: Rect) =>
            sheet('s1')
                .rulesIn('validation', rect)
                .map(({ id }) => id);
        expect(ids([12, 12, 20, 20])).toEqual(['s1/split']);
        expect(ids([4, 4, 10, 10])).toEqual(['s1/split']);
        expect(ids([13, 2, 20, 20])).toEqual([]);
        expect(ids([4, 13, 9, 20])).toEqual([]);
        expect(ids([LAST_ROW, 0, LAST_ROW, 1])).toEqual(['s1/column']);
    });

    test('a rule whose ranges straddle the rectangle brings each range it meets', () => {
        const [split] = sheet('s1')
            .rulesIn('validation', [0, 0, 11, 11])
            .filter(({ id }) => id === 's1/split');
        expect(split.ranges.toSorted((a, b) => a[0] - b[0])).toEqual([
            [0, 0, 0, 0],
            [10, 10, 12, 12],
        ]);
    });

    test('each sheet reads its own rules of each type, under ids its sheet scopes', () => {
        expect(
            sheet('s2')
                .rulesIn('validation', [0, 0, 0, 0])
                .map(({ id }) => id),
        ).toEqual(['s2/late']);
        expect(
            sheet('s1')
                .rulesIn('conditionalFormat', [0, 0, 9, 9])
                .map(({ id }) => id),
        ).toEqual(['s1/format-1']);
        expect(
            sheet('s2')
                .rulesIn('conditionalFormat', [0, 0, 9, 9])
                .map(({ id }) => id),
        ).toEqual(['s2/format-1']);
        expect(sheet('s2').rulesIn('conditionalFormat', [1, 1, 9, 9])).toEqual([]);
    });
});

describe('engine/book/handle — commentsIn', () => {
    test('the comments on the rectangle’s cells, by row, column and id, its edges included', () => {
        expect(sheet('s1').commentsIn([0, 0, 5, 5])).toEqual([
            { id: 'c1', row: 0, column: 0 },
            { id: 'c2', row: 5, column: 5 },
            { id: 'c3', row: 5, column: 5 },
        ]);
        expect(
            sheet('s1')
                .commentsIn([5, 5, 9, 9])
                .map(({ id }) => id),
        ).toEqual(['c2', 'c3']);
        expect(sheet('s1').commentsIn([1, 0, 4, 9])).toEqual([]);
        expect(sheet('s1').commentsIn([0, 1, 9, 4])).toEqual([]);
        expect(sheet('s1').commentsIn([6, 6, 9, 9])).toEqual([]);
    });

    test('a lower row comes later whatever its column, and a comment keeps its row and column apart', () => {
        const sheet = cellsOf(
            workbookOf({ records: { comment: { z: { row: 1, column: 0 }, y: { row: 0, column: 4 } } } }),
        ).sheet('s1');
        expect(sheet?.commentsIn([0, 0, 9, 9])).toEqual([
            { id: 'y', row: 0, column: 4 },
            { id: 'z', row: 1, column: 0 },
        ]);
    });

    test('each sheet reads its own comments', () => {
        expect(sheet('s2').commentsIn([0, 0, 9, 9])).toEqual([{ id: 'c4', row: 1, column: 1 }]);
        expect(sheet('s1').commentsIn([1, 1, 1, 1])).toEqual([]);
    });
});
