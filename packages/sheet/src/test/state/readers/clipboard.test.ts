// A copy reads the book: the text of each cell as the clipboard carries it, the td a merge writes on its first cell, the
// sides on a merge's outer edge, the cell's CSS, and the widths and heights of the lines it crosses.

import { describe, expect, test } from 'bun:test';
import type { ComputeMap } from '../../../engine/conditional-format';
import { handleCopy } from '../../../state/events/copy';
import { getStyleByCell } from '../../../state/modules/cell';
import { consumePendingCopy, copySelection } from '../../../state/modules/clipboard';
import { dropdownItems } from '../../../state/modules/data-validation';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { listRule, sourceRule } from '../factories/validations';

const SIDE = { style: 1, color: '#ff0000' };

function copied(range: { row: number[]; column: number[] }, workbook = sample()) {
    const ctx = bookContext(workbook, {
        selections: [{ ...range, row_focus: range.row[0], column_focus: range.column[0] }],
    });
    handleCopy(ctx);
    const copy = consumePendingCopy();
    if (!copy) throw new Error('nothing copied');
    return copy;
}

function sample() {
    return workbookOf({
        cells: {
            A1: 1234.5678901234,
            B1: 0.25,
            C1: 3.75,
            D1: true,
            A2: { s: [{ v: 'bold ', bl: 1 }, { v: 'plain' }] },
            B2: '=1/0',
            C2: 'text <b>',
            A3: 'merged',
            D3: 45_000,
        },
        looks: [
            ['B1', { fa: '0%' }],
            ['C1', { fa: 'w0' }],
            ['D3', { fa: 'yyyy-mm-dd' }],
            ['A3', { bl: 1, bg: '#00ff00', ht: 2, bdt: SIDE, bdl: { style: 1, color: '#00ff00' } }],
            ['B4', { bdb: SIDE, bdr: SIDE }],
            ['A4', { bdl: SIDE, bdb: { style: 8, color: '#0000ff' } }],
            ['C2', { fc: '#ff0000', it: 1, vt: 2, un: 1 }],
        ],
        merges: ['A3:B4'],
        columns: [[[1, 1], { size: 120 }]],
        rows: [[[1, 1], { size: 33 }]],
    });
}

describe('a copy of the book', () => {
    test('carries each cell as the clipboard shows it: a General number whole, a width format raw, the rest as shown', () => {
        const { plainText, cellText } = copied({ row: [0, 1], column: [0, 3] });
        expect(cellText).toBe('1234.5678901234\t25%\t3.75\tTRUE\nbold plain\t#DIV/0!\ttext <b>\t');
        expect(plainText).toBe(cellText);
    });

    test('writes a merge once, spanned, with the sides of its outer edge, and blanks the cells it covers', () => {
        const { html, cellText } = copied({ row: [2, 3], column: [0, 3] });
        expect(cellText).toBe('merged\t\t\t2023-03-15\n\t\t\t');
        expect(html).toContain(
            '<td rowspan="2" colspan="2" style="height:20px;background:#00ff00;text-align:right;font-weight:bold;border-left:1px solid #ff0000;border-right:1px solid #ff0000;border-top:1px solid #ff0000;border-bottom:1px solid #ff0000;">merged</td>',
        );
        expect(html.match(/<td /g)?.length).toBe(1 + 2 + 2);
    });

    // handleCopy refuses a range that cuts a merge, so this is the copy below it, as a caller with such a range gets it.
    test('a merge copied in part takes the sides of the part only', () => {
        const ctx = bookContext(sample(), {
            selections: [{ row: [2, 2], column: [0, 1], row_focus: 2, column_focus: 0 }],
        });
        copySelection(ctx);
        expect(consumePendingCopy()?.html).toContain(
            'style="height:20px;background:#00ff00;text-align:right;font-weight:bold;border-left:1px solid #00ff00;border-top:1px solid #ff0000;">merged',
        );
    });

    test("takes the lines' sizes, the default where a line has none, and a cell's CSS from its look", () => {
        const { html } = copied({ row: [1, 1], column: [1, 2] });
        expect(html).toContain('<colgroup width="120px"></colgroup><colgroup width="100px"></colgroup>');
        expect(html).toContain('<td  style="height:33px;">#DIV/0!</td>');
        expect(html).toContain(
            '<td  style="vertical-align:bottom;font-style:italic;color:#ff0000;border-bottom:1px solid #ff0000;">text &lt;b&gt;</td>',
        );
    });

    test("a line without a size takes the sheet's default", () => {
        const { html } = copied(
            { row: [0, 0], column: [0, 0] },
            workbookOf({ fields: { defaultColWidth: 80, defaultRowHeight: 25 } }),
        );
        expect(html).toContain('<colgroup width="80px"></colgroup><tr><td  style="height:25px;"></td>');
    });

    test('a conditional format colors a cell the book holds something for, and no empty cell', () => {
        const ctx = bookContext(sample());
        const rule: ComputeMap = [[{ bg: '#0000ff' }]];
        rule[9] = Array(10).fill({ bg: '#0000ff' });
        expect(getStyleByCell(ctx, 0, 0, rule)).toEqual({ background: '#0000ff' });
        expect(getStyleByCell(ctx, 9, 9, rule)).toEqual({});
    });

    test("a conditional format's bold, italic, underline and strikethrough reach the cell's CSS", () => {
        const css = getStyleByCell(bookContext(sample()), 0, 0, [[{ fc: '#ff0000', bl: 1, it: 1, un: 1, cl: 1 }]]);
        expect(css).toEqual({
            fontWeight: 'bold',
            fontStyle: 'italic',
            color: '#ff0000',
            textDecoration: 'line-through',
            borderBottom: '1px solid #ff0000',
        });
    });

    // A cell without one writes none, so the program it lands in reads its own default, the bottom in Excel and Google.
    test("a cell's td names its vertical alignment: the top, the bottom, or the middle", () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: 'x', B1: 'x', C1: 'x', D1: 'x' },
                looks: [
                    ['A1', { vt: 1 }],
                    ['B1', { vt: 2 }],
                    ['C1', { vt: 0 }],
                ],
            }),
        );
        const aligned = [0, 1, 2, 3].map((c) => getStyleByCell(ctx, 0, c).verticalAlign ?? 'none');
        expect(aligned).toEqual(['top', 'bottom', 'middle', 'none']);
    });

    test('a cell that holds nothing and wears the plain look writes an empty td without CSS', () => {
        const { html } = copied({ row: [5, 5], column: [5, 5] });
        expect(html).toContain('<td  style="height:20px;"></td>');
    });
});

describe('a copy over a filter', () => {
    // Rows 2 and 3 are left out by the filter on column A.
    const filtered = (merges: string[] = []) =>
        workbookOf({
            cells: { A1: 'head', A2: 'out', A3: 'out too', A4: 'kept', B4: 'beside' },
            merges,
            records: {
                filter: { f: { rect: [0, 0, 3, 1] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[1, 2]] } },
            },
        });

    test('leaves the rows the filter leaves out, so the block closes up', () => {
        expect(copied({ row: [0, 3], column: [0, 1] }, filtered()).plainText).toBe('head\t\nkept\tbeside');
    });

    test('a merge with rows on both sides of the filter refuses the copy, with a notice', () => {
        const ctx = bookContext(filtered(['B3:B4']), {
            selections: [{ row: [0, 3], column: [0, 1], row_focus: 0, column_focus: 0 }],
        });
        handleCopy(ctx);
        expect(consumePendingCopy()).toBeNull();
        expect(ctx.warning).toContain('a filter partly hides');
    });

    test('a merge the filter leaves out whole is no refusal', () => {
        expect(copied({ row: [0, 3], column: [0, 1] }, filtered(['B2:B3'])).plainText).toBe('head\t\nkept\tbeside');
    });
});

describe('a copy over merges and rules', () => {
    const selected = (ranges: number[][], workbook = sample()) => {
        const ctx = bookContext(workbook, {
            selections: ranges.map(([top, left, bottom, right]) => ({
                row: [top, bottom],
                column: [left, right],
                row_focus: top,
                column_focus: left,
            })),
        });
        handleCopy(ctx);
        return consumePendingCopy();
    };

    test('a range that cuts through a merge copies nothing, and one that holds it whole copies', () => {
        const merged = workbookOf({ cells: { A1: 'a', B2: 'merged' }, merges: ['B2:C3'] });
        expect(selected([[0, 0, 1, 1]], merged)).toBeNull();
        expect(selected([[1, 2, 2, 2]], merged)).toBeNull();
        expect(selected([[0, 0, 2, 2]], merged)?.plainText).toBe('a\t\t\n\tmerged\t\n\t\t');
    });

    test('several ranges over a conditional format are refused, and one range is not', () => {
        const ruled = workbookOf({
            cells: { A1: 5, A2: 1, C1: 2, C2: 3 },
            records: {
                conditionalFormat: {
                    r: {
                        type: 'default',
                        order: 'a0',
                        ranges: [[0, 0, 5, 0]],
                        look: { bg: '#ff0000' },
                        conditionName: 'greaterThan',
                        conditionValue: ['3'],
                    },
                },
            },
        });
        expect(
            selected(
                [
                    [0, 0, 1, 0],
                    [0, 2, 1, 2],
                ],
                ruled,
            ),
        ).toBeNull();
        expect(
            selected(
                [
                    [1, 0, 1, 0],
                    [1, 2, 1, 2],
                ],
                ruled,
            )?.plainText,
        ).toBe('1\t3');
        expect(selected([[0, 0, 1, 0]], ruled)?.plainText).toBe('5\n1');
    });
});

describe('a list rule reads its source from the book', () => {
    const lists = () =>
        bookContext(
            workbookOf(
                { name: 'One', cells: { A1: 'x' } },
                {
                    name: 'Data',
                    cells: { A1: 'red', A2: 'green', A3: 0.5, A5: 'red', B1: 'other' },
                    looks: [['A3', { fa: '0%' }]],
                },
            ),
        );

    test('a range on another sheet gives each value once, as the grid shows it', () => {
        expect([...dropdownItems(lists(), sourceRule('s2', [0, 0, 4, 0])).options.keys()]).toEqual([
            'red',
            'green',
            '50%',
        ]);
    });

    test("a whole column stops at the sheet's used part, and typed values are the list itself", () => {
        expect([...dropdownItems(lists(), sourceRule('s2', [0, 0, 1_048_575, 0])).options.keys()]).toEqual([
            'red',
            'green',
            '50%',
        ]);
        expect([...dropdownItems(lists(), listRule(['a', 'b', 'c'])).options.keys()]).toEqual(['a', 'b', 'c']);
        expect([...dropdownItems(lists(), sourceRule('gone', [0, 0, 4, 0])).options.keys()]).toEqual([]);
    });
});
