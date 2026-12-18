import { describe, expect, test } from 'bun:test';
import { MAX_RULE_RANGES } from '@workspace/lib/sheets';
import type { Rect } from '@workspace/lib/sheets/ops';
import type { Context } from '../../../state/context';
import { onSheet, rangesText, ruleRanges, selectionText } from '../../../state/modules/rule-ranges';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

const LAST_ROW = 1_048_575;
const LAST_COLUMN = 16_383;

const contextOf = (params: Partial<Context> = {}) =>
    bookContext(workbookOf({ name: 'Main' }, { name: 'Data' }, { name: 'My sheet' }), params);

describe('ruleRanges', () => {
    const read: [string, Rect[]][] = [
        [
            'B2:B6, D1',
            [
                [1, 1, 5, 1],
                [0, 3, 0, 3],
            ],
        ],
        [' b2 ', [[1, 1, 1, 1]]],
        ['$B$2:$B$6', [[1, 1, 5, 1]]],
        ['B6:B2', [[1, 1, 5, 1]]],
        ['B:B', [[0, 1, LAST_ROW, 1]]],
        ['2:2', [[1, 0, 1, LAST_COLUMN]]],
    ];
    test.each(read)('reads %s', (text, ranges) => {
        expect(ruleRanges(contextOf(), text)).toEqual(ranges);
    });

    test.each(['', 'foo', 'Data!A1', 'Main!A1', 'A1,', 'A1 B2', '=A1', 'A1048577'])('refuses "%s"', (text) => {
        expect(ruleRanges(contextOf(), text)).toBeUndefined();
    });

    test('reads as many ranges as a rule may hold, and refuses one more', () => {
        const list = (count: number) => Array.from({ length: count }, () => 'A1').join(',');
        expect(ruleRanges(contextOf(), list(MAX_RULE_RANGES))).toHaveLength(MAX_RULE_RANGES);
        expect(ruleRanges(contextOf(), list(MAX_RULE_RANGES + 1))).toBeUndefined();
    });
});

describe('rangesText', () => {
    test.each(['B:B', 'B2:B1048576', 'B:D', '2:2', '2:4', 'B2', 'B2:C6, D1', 'A:XFD'])('gives %s back', (text) => {
        expect(rangesText(ruleRanges(contextOf(), text) ?? [])).toBe(text);
    });
});

describe('selectionText', () => {
    const selections: Context['selections'] = [
        { row: [1, 5], column: [1, 1] },
        { row: [0, 0], column: [3, 3] },
    ];

    test('names every selected range, or the last alone', () => {
        const ctx = contextOf({ selections });
        expect(selectionText(ctx, 's1', true)).toBe('B2:B6, D1');
        expect(selectionText(ctx, 's1', false)).toBe('D1');
    });

    test('names a header pick as the whole column or row, however far the grid shows', () => {
        const column = contextOf({ selections: [{ row: [0, 83], column: [1, 1], column_select: true }] });
        expect(selectionText(column, 's1', true)).toBe('B:B');
        const row = contextOf({ selections: [{ row: [1, 1], column: [0, 59], row_select: true }] });
        expect(selectionText(row, 's1', true)).toBe('2:2');
    });

    test('names the sheet of cells on another sheet', () => {
        expect(selectionText(contextOf({ selections, currentSheetId: 's2' }), 's1', false)).toBe('Data!D1');
        expect(selectionText(contextOf({ selections, currentSheetId: 's3' }), 's1', true)).toBe(
            "'My sheet'!B2:B6, 'My sheet'!D1",
        );
    });
});

describe('onSheet', () => {
    test('is the context itself on its own sheet, and a copy that reads another', () => {
        const ctx = contextOf();
        expect(onSheet(ctx, 's1')).toBe(ctx);
        expect(onSheet(ctx, 's2').currentSheetId).toBe('s2');
        expect(ctx.currentSheetId).toBe('s1');
    });
});
