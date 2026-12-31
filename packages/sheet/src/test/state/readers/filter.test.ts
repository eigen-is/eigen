import { describe, expect, test } from 'bun:test';
import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import type { Span } from '@workspace/lib/sheets/ops';
import { shownFilterRect } from '../../../state/modules/filter';
import type { FilterEntry } from '../../../state/modules/filter-menu';
import {
    dateTree,
    foundEntries,
    getFilterColumnColors,
    getFilterColumnValues,
    rowsToHide,
} from '../../../state/modules/filter-menu';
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
        const { values } = getFilterColumnValues(ctx, 0, 0, 6);
        expect(values.map(({ text, rows, tick }) => [text, rows, tick])).toEqual([
            ['1.00', [1, 3, 5], 'indeterminate'],
            ['09:30', [2, 4], true],
            ['2.00', [6], true],
        ]);
    });

    test('a number and a text that show alike are one value, and a blank is not the text null', () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: 'n', A2: 1, A3: { v: '1' }, A4: 'null', A6: 1 },
                records: { filter: { f: { rect: [0, 0, 5, 0] } } },
            }),
        );
        const { values } = getFilterColumnValues(ctx, 0, 0, 5);
        expect(values.map(({ key, text, rows }) => [key, text, rows])).toEqual([
            ['"1"', '1', [1, 2, 5]],
            ['"null"', 'null', [3]],
            ['null', '(Null)', [4]],
        ]);
    });

    test("a column's values list what shows, dates by year, month and day, and the rows its own filter hides", () => {
        const { values, days } = getFilterColumnValues(filtered(), 0, 0, 5);
        expect(values.map(({ text, tick }) => [text, tick])).toEqual([
            ['5', false],
            ['50%', true],
            ['#DIV/0!', true],
        ]);
        expect(
            dateTree(days).map(({ text, children }) => [text, children[0].text, children[0].children[0].text]),
        ).toEqual([['2023', 'March', '15']]);
    });

    test("the rows other columns hide stay out, and its own column's spans untick the values on them", () => {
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
        const { values, hidden } = getFilterColumnValues(ctx, 0, 0, 7);
        expect(values.map(({ rows, tick }) => [rows, tick])).toEqual([
            [[1], false],
            [[4], true],
            [[5], false],
            [[6], true],
        ]);
        expect(hidden).toEqual([1, 5]);
    });

    test('the colors list each fill and text color, partly ticked where the filter of its own column hides some of its rows', () => {
        const { bgColors, fcColors } = getFilterColumnColors(filtered(), 0, 0, 5);
        expect(bgColors.map(({ color, tick, rows }) => [color, tick, rows])).toEqual([
            ['#ffffff', 'indeterminate', [1, 3, 4, 5]],
            ['#ff0000', true, [2]],
        ]);
        expect(fcColors.map(({ color, tick }) => [color, tick])).toEqual([
            ['#000000', 'indeterminate'],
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

// apple, apple, pear, plum, fig and pear on rows 1 to 6, yellow on 1, 3 and 5, with the rows of `hidden` hidden by the
// column's own filter. The text of row 4 is red.
function fruit(hidden: number[]) {
    return bookContext(
        workbookOf({
            cells: { A1: 'Fruit', A2: 'apple', A3: 'apple', A4: 'pear', A5: 'plum', A6: 'fig', A7: 'pear' },
            looks: [
                ['A2', { bg: '#ffff00' }],
                ['A4', { bg: '#ffff00' }],
                ['A5', { fc: '#ff0000' }],
                ['A6', { bg: '#ffff00' }],
            ],
            records: {
                filter: { f: { rect: [0, 0, 6, 0] } },
                filterColumn: { k: { filter: 'f', column: 0, rows: hidden.map((row): Span => [row, row]) } },
            },
        }),
    );
}

// The rows an Apply hides after the user changed the ticks of the entries `changes` names.
function hiddenAfter<E extends FilterEntry>(
    entries: E[],
    hidden: number[],
    nameOf: (entry: E) => string,
    changes: Record<string, boolean>,
) {
    const ticks = new Map(entries.map((entry) => [entry.key, changes[nameOf(entry)] ?? entry.tick]));
    return rowsToHide(entries, hidden, ticks).toSorted((a, b) => a - b);
}

describe('the rows an Apply hides', () => {
    test.each<[string, number[], Record<string, boolean>, number[]]>([
        ['nothing changed', [2, 4, 6], {}, [2, 4, 6]],
        ['pear unticked', [2, 4, 6], { pear: false }, [2, 3, 4, 6]],
        ['apple ticked', [2, 4, 6], { apple: true }, [4, 6]],
        ['all ticked', [2, 4, 6], { apple: true, pear: true, plum: true, fig: true }, []],
    ])('by values, %s', (_, hiddenNow, changes, expected) => {
        const { values, hidden } = getFilterColumnValues(fruit(hiddenNow), 0, 0, 6);
        expect(hiddenAfter(values, hidden, ({ text }) => text, changes)).toEqual(expected);
    });

    // A row has a fill and a text color, and one of the two unticked hides it.
    test.each<[string, number[], Record<string, boolean>, number[]]>([
        ['nothing changed after plum was hidden by its value', [4], {}, [4]],
        ['white ticked after white was hidden, the red text on it still unticked', [2, 4, 6], { '#ffffff': true }, [4]],
        ['white and red ticked', [2, 4, 6], { '#ffffff': true, '#ff0000': true }, []],
        ['yellow unticked', [4], { '#ffff00': false }, [1, 3, 4, 5]],
    ])('by colors, %s', (_, hiddenNow, changes, expected) => {
        const { bgColors, fcColors, hidden } = getFilterColumnColors(fruit(hiddenNow), 0, 0, 6);
        expect(hiddenAfter([...bgColors, ...fcColors], hidden, ({ color }) => color, changes)).toEqual(expected);
    });

    test('an entry the menu never listed keeps the state of each of its rows', () => {
        const { values, hidden } = getFilterColumnValues(fruit([2, 4]), 0, 0, 6);
        const ticks = new Map([['"plum"', true]]);
        expect(rowsToHide(values, hidden, ticks)).toEqual([2]);
    });
});

// Days in three formats, 24 April 2023 in two of them, beside a text, a number and a blank.
function searched() {
    const ctx = bookContext(
        workbookOf({
            cells: { A1: 'When', A2: 45_000, A3: 45_040, A4: 45_040.6, A5: 45_500, A6: 'Plan April', A7: 16 },
            looks: [
                ['A2:A3', { fa: 'dd/MM/yyyy' }],
                ['A4', { fa: 'd MMM yyyy' }],
                ['A5', { fa: 'yyyy-MM-dd' }],
                ['A7', { fa: '0.00' }],
            ],
            records: { filter: { f: { rect: [0, 0, 7, 0] } } },
        }),
    );
    return getFilterColumnValues(ctx, 0, 0, 7);
}

describe('a search in the filter menu', () => {
    test.each<[string, string[], string[]]>([
        ['april', ['2023-04-24'], ['Plan April']],
        ['24/04', ['2023-04-24'], []],
        ['24 APR', ['2023-04-24'], []],
        ['2023-04', ['2023-04-24'], []],
        ['/2023', ['2023-03-15', '2023-04-24'], []],
        ['07', ['2024-07-27'], []],
        ['16.0', [], ['16.00']],
        ['null', [], ['(Null)']],
        ['1999', [], []],
    ])(
        'for %s finds a day by its ISO date, its month and the texts it shows, and a value by its text',
        (typed, days, values) => {
            const found = foundEntries(searched(), typed);
            expect(found.days.map(({ key }) => key)).toEqual(days);
            expect(found.values.map(({ text }) => text)).toEqual(values);
        },
    );

    test('keeps a day whole, with the rows of its other format, and drops the months it did not find', () => {
        const [year, ...others] = dateTree(foundEntries(searched(), '24/04').days);
        expect(others).toEqual([]);
        expect(year.children.map(({ text }) => text)).toEqual(['April']);
        expect(year.days.map(({ rows }) => rows)).toEqual([[2, 3]]);
    });

    test('that is empty gives the list as it is', () => {
        const listed = searched();
        expect(foundEntries(listed, '')).toBe(listed);
    });
});
