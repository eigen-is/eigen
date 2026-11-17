// The filter menu reads the book: a column's values and dates, its colors, the rows a condition hides, the rows the
// other columns' filters hide, the merge that refuses a sort, and the range a filter on one cell widens to.

import { describe, expect, test } from 'bun:test';
import {
    createFilter,
    getFilterColumnColors,
    getFilterColumnValues,
    getFilterConditionHiddenRows,
    sortFilterRange,
} from '../../../state/modules/filter';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

// A filter over A1:B6, its header on row 0. Column B's filter hides row 3.
function filtered() {
    return bookContext(
        workbookOf({
            cells: {
                A1: 'Head',
                A2: 5,
                A3: 45_000,
                A4: 'hidden by B',
                A5: 0.5,
                A6: '=1/0',
                B4: 'x',
            },
            looks: [
                ['A3', { fa: 'yyyy-mm-dd', bg: '#ff0000' }],
                ['A5', { fa: '0%', fc: '#00ff00' }],
            ],
            rows: [[[4, 4], { hidden: 1 }]],
            records: {
                filter: { f: { rect: [0, 0, 5, 1] } },
                filterColumn: {
                    b: { filter: 'f', column: 1, rows: [[3, 3]] },
                    a: { filter: 'f', column: 0, rows: [[1, 1]] },
                },
            },
        }),
    );
}

describe('the filter menu reads the book', () => {
    test("a column's values list what shows, dates by year, month and day, and the rows its own filter hides", () => {
        const { values, valuesUncheck, dates, visibleRows } = getFilterColumnValues(filtered(), 0, 0, 5);
        expect(visibleRows).toEqual([1, 2, 4, 5]);
        expect(values.map(({ value, text }) => [value, text])).toEqual([
            [5, '5'],
            [0.5, '50%'],
            ['#DIV/0!', '#DIV/0!'],
        ]);
        expect(valuesUncheck).toEqual(['5#$$$#5']);
        expect(dates.map(({ text, children }) => [text, children[0].text, children[0].children[0].text])).toEqual([
            ['2023', 'March', '15'],
        ]);
    });

    test("a condition hides the rows that fail it, past the rows the other columns' filters hide", () => {
        const hidden = getFilterConditionHiddenRows(filtered(), 0, 0, 5, {
            conditionName: 'textContains',
            values: ['%'],
        });
        expect(hidden).toEqual({ 1: 0, 2: 0, 5: 0 });
    });

    test('the colors list each fill and text color, unchecked where a row is hidden by hand or by a filter', () => {
        const { bgColors, fcColors } = getFilterColumnColors(filtered(), 0, 0, 5);
        expect(bgColors.map(({ color, checked, rows }) => [color, checked, rows])).toEqual([
            ['#ffffff', false, [1, 3, 4, 5]],
            ['#ff0000', true, [2]],
        ]);
        expect(fcColors.map(({ color, checked }) => [color, checked])).toEqual([
            ['#000000', false],
            ['#00ff00', false],
        ]);
    });

    test('a merge under the header refuses the sort', () => {
        const merged = bookContext(workbookOf({ merges: ['B3:B4'] }));
        expect(sortFilterRange(merged, 0, 0, 5, 1, 0, true)).toContain('merged cells');
        const above = bookContext(workbookOf({ merges: ['A1:B1'] }));
        expect(sortFilterRange(above, 0, 0, 5, 1, 0, true)).toBeNull();
    });

    test('a filter on one cell widens to the run of filled cells in its row', () => {
        const ctx = bookContext(workbookOf({ cells: { B2: 1, C2: 'x', D2: true, F2: 2 } }));
        ctx.selections = [{ row: [1, 1], column: [2, 2], row_focus: 1, column_focus: 2 }];
        createFilter(ctx);
        expect(ctx.sheets[0].filterRange?.column).toEqual([1, 3]);
        // A run that reaches the grid's last column takes it.
        const last = bookContext(workbookOf({ cells: { I2: 1, J2: 2 } }));
        last.selections = [{ row: [1, 1], column: [9, 9], row_focus: 1, column_focus: 9 }];
        createFilter(last);
        expect(last.sheets[0].filterRange?.column).toEqual([8, 9]);
    });
});
