// A copy reads the book: the text of each cell as the clipboard carries it, the td a merge writes on its first cell, the
// sides on a merge's outer edge, the cell's CSS, and the widths and heights of the lines it crosses.

import { describe, expect, test } from 'bun:test';
import { handleCopy } from '../../../state/events/copy';
import { getStyleByCell } from '../../../state/modules/cell';
import { consumePendingCopy } from '../../../state/modules/clipboard';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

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

    test('a merge copied in part takes the sides of the part only', () => {
        const { html } = copied({ row: [2, 2], column: [0, 1] });
        expect(html).toContain(
            'style="height:20px;background:#00ff00;text-align:right;font-weight:bold;border-left:1px solid #00ff00;border-top:1px solid #ff0000;">merged',
        );
    });

    test("takes the lines' sizes, the default where a line has none, and a cell's CSS from its look", () => {
        const { html } = copied({ row: [1, 1], column: [1, 2] });
        expect(html).toContain('<colgroup width="120px"></colgroup><colgroup width="100px"></colgroup>');
        expect(html).toContain('<td  style="height:33px;">#DIV/0!</td>');
        expect(html).toContain(
            '<td  style="align-items:flex-end;font-style:italic;color:#ff0000;border-bottom:1px solid #ff0000;">text &lt;b&gt;</td>',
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
        const rule = { '0_0': { cellColor: '#0000ff' }, '9_9': { cellColor: '#0000ff' } };
        expect(getStyleByCell(ctx, 0, 0, rule)).toEqual({ background: '#0000ff' });
        expect(getStyleByCell(ctx, 9, 9, rule)).toEqual({});
    });

    test("a cell's box sits at its vertical alignment: the top, the bottom, or the middle", () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: 'x', B1: 'x', C1: 'x' },
                looks: [
                    ['A1', { vt: 1 }],
                    ['B1', { vt: 2 }],
                    ['C1', { vt: 0 }],
                ],
            }),
        );
        const aligned = [0, 1, 2].map((c) => getStyleByCell(ctx, 0, c).alignItems ?? 'top');
        expect(aligned).toEqual(['top', 'flex-end', 'center']);
    });

    test('a cell that holds nothing and wears the plain look writes an empty td without CSS', () => {
        const { html } = copied({ row: [5, 5], column: [5, 5] });
        expect(html).toContain('<td  style="height:20px;"></td>');
    });
});
