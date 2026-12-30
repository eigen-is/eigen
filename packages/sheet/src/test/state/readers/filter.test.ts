import { describe, expect, test } from 'bun:test';
import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import { shownFilterRect } from '../../../state/modules/filter';
import { getFilterColumnColors, getFilterColumnValues } from '../../../state/modules/filter-menu';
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
    test('one value shown two ways lists once for each way, with its rows', () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: 'n', A2: 0.5, A3: 0.5, A4: 0.5 },
                looks: [['A3', { fa: '0%' }]],
                records: { filter: { f: { rect: [0, 0, 3, 0] } } },
            }),
        );
        const { values } = getFilterColumnValues(ctx, 0, 0, 3);
        expect(values.map(({ text, rows }) => [text, rows])).toEqual([
            ['0.5', [1, 3]],
            ['50%', [2]],
        ]);
    });

    test('cells that show alike list once with all their rows, whatever values are under them', () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: 'n', A2: 1.001, A3: 0.395_833, A4: 1.002, A5: 0.395_84, A6: { v: '1.00' }, A7: 2 },
                looks: [
                    ['A2:A7', { fa: '0.00' }],
                    ['A3', { fa: 'hh:mm' }],
                    ['A5', { fa: 'hh:mm' }],
                ],
                records: {
                    filter: { f: { rect: [0, 0, 6, 0] } },
                    filterColumn: { a: { filter: 'f', column: 0, rows: [[3, 3]] } },
                },
            }),
        );
        const { values, valuesUncheck } = getFilterColumnValues(ctx, 0, 0, 6);
        expect(values.map(({ text, rows }) => [text, rows])).toEqual([
            ['1.00', [1, 3, 5]],
            ['09:30', [2, 4]],
            ['2.00', [6]],
        ]);
        expect(valuesUncheck).toEqual([values[0].key]);
    });

    test('unchecking a shown value hides every row that shows it, the number and the text alike', () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: 'n', A2: 1, A3: { v: '1' }, A4: 'null', A6: 1 },
                records: { filter: { f: { rect: [0, 0, 5, 0] } } },
            }),
        );
        const { values, valueRowMap } = getFilterColumnValues(ctx, 0, 0, 5);
        expect(values.map(({ key, text }) => [text, valueRowMap[key]])).toEqual([
            ['1', [1, 2, 5]],
            ['null', [3]],
            ['(Null)', [4]],
        ]);
    });

    test("a column's values list what shows, dates by year, month and day, and the rows its own filter hides", () => {
        const { values, valuesUncheck, dates } = getFilterColumnValues(filtered(), 0, 0, 5);
        expect(values.map(({ text }) => text)).toEqual(['5', '50%', '#DIV/0!']);
        expect(valuesUncheck).toEqual([values[0].key]);
        expect(dates.map(({ text, children }) => [text, children[0].text, children[0].children[0].text])).toEqual([
            ['2023', 'March', '15'],
        ]);
    });

    test("the rows other columns hide stay out, and its own column's spans uncheck the values on them", () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: 'n', A2: 1, A3: 2, A4: 3, A5: 4, A6: 5, A7: 6, A8: 7 },
                records: {
                    filter: { f: { rect: [0, 0, 7, 1] } },
                    filterColumn: {
                        a: {
                            filter: 'f',
                            column: 0,
                            rows: [
                                [1, 2],
                                [5, 5],
                            ],
                        },
                        b: { filter: 'f', column: 1, rows: [[2, 3]] },
                        c: { filter: 'f', column: 2, rows: [[7, 7]] },
                    },
                },
            }),
        );
        const { values, valuesUncheck } = getFilterColumnValues(ctx, 0, 0, 7);
        expect(values.flatMap(({ rows }) => rows)).toEqual([1, 4, 5, 6]);
        expect(valuesUncheck).toEqual([values[0].key, values[2].key]);
    });

    test('the colors list each fill and text color, unchecked only where the filter of its own column hides a row', () => {
        const { bgColors, fcColors } = getFilterColumnColors(filtered(), 0, 0, 5);
        expect(bgColors.map(({ color, checked, rows }) => [color, checked, rows])).toEqual([
            ['#ffffff', false, [1, 3, 4, 5]],
            ['#ff0000', true, [2]],
        ]);
        expect(fcColors.map(({ color, checked }) => [color, checked])).toEqual([
            ['#000000', false],
            ['#00ff00', true],
        ]);
    });

    test('a text color is the one the number format gives the value', () => {
        const fa = '0;[Red]-0';
        const ctx = bookContext(
            workbookOf({
                cells: { A2: 5, A3: -5 },
                looks: [
                    ['A2', { fa }],
                    ['A3', { fa }],
                ],
            }),
        );
        const { fcColors } = getFilterColumnColors(ctx, 0, 0, 2);
        expect(fcColors.map(({ color, rows }) => [color, rows])).toEqual([
            ['#000000', [1]],
            ['#ff0000', [2]],
        ]);
    });

    test('a color written in capitals and in small letters is one color', () => {
        const ctx = bookContext(
            workbookOf({
                looks: [
                    ['A2', { bg: '#FF0000' }],
                    ['A3', { bg: '#ff0000' }],
                    ['A4', { bg: '#F00' }],
                ],
            }),
        );
        const { bgColors } = getFilterColumnColors(ctx, 0, 0, 4);
        expect(bgColors.map(({ color, rows }) => [color, rows])).toEqual([
            ['#ff0000', [1, 2, 3]],
            ['#ffffff', [4]],
        ]);
    });

    test('a range past the shown grid is read to its last row and column, never one past them', () => {
        const ctx = bookContext(
            workbookOf({ records: { filter: { f: { rect: [2, 1, GRID_ROWS - 1, GRID_COLUMNS - 1] } } } }),
        );
        const rows = ctx.visibledatarow.length;
        const columns = ctx.visibledatacolumn.length;
        expect(rows).toBeLessThan(GRID_ROWS);
        expect(shownFilterRect(ctx)).toEqual([2, 1, rows - 1, columns - 1]);
    });
});
