// The clipboard table this builds serializes each cell's style object into a
// `style="…"` attribute. That serializer is the same one the rich-text runs in
// modules/cell.ts use — it lived in both files, and only cell.ts's copy was ever
// hardened, so a color authored by a collaborator could close the attribute here.

import { describe, expect, test } from 'bun:test';
import { rangeLabel } from '../../../state/modules/cell';
import { consumePendingCopy, copy } from '../../../state/modules/clipboard';
import { activeCell, normalizeSelection } from '../../../state/modules/selection';
import { moveHighlightRange } from '../../../state/modules/selection-move';
import { copied } from '../factories/clipboard';
import type { SheetsContext } from '../factories/context';
import { contextFactory, loaded } from '../factories/context';

describe('state/modules/selection — what a copy puts on the clipboard', () => {
    function styledContext(fc: string) {
        const ctx = contextFactory() as SheetsContext;
        ctx.sheets[0].data = [[{ v: 'x', m: 'x', fc }, null, null, null]];
        return loaded(ctx);
    }

    test('a style value cannot close its own attribute', () => {
        const html = copied(styledContext('red" onload="alert(1)'), [{ row: [0, 0], column: [0, 0] }])?.html;
        const styleValue = /<td[^>]*style="([^"]*)"/.exec(html ?? '')?.[1];
        expect(styleValue).toBeDefined();
        // What matters is that nothing escapes the quotes; the text left inside the
        // value is an inert CSS declaration.
        expect(styleValue).not.toMatch(/["<>]/);
    });

    test('a plain colour still serialises as CSS', () => {
        const html = copied(styledContext('#ff0000'), [{ row: [0, 0], column: [0, 0] }])?.html;
        expect(html).toContain('color:#ff0000;');
    });

    // A collaborator can store any value in a border's color, a row's height, a column's width or a merge's
    // span, and a paste into another app would load what the copied HTML says.
    test('forged borders, track sizes and spans give the copied HTML no extra CSS or attributes', () => {
        const forged = ['#000;background-image:url(//tracker)', '#000" onmouseover="alert(1)'];
        for (const color of forged) {
            const ctx = contextFactory() as SheetsContext;
            ctx.sheets[0].data = [
                [{ v: 'x', m: 'x', mc: JSON.parse('{"r":0,"c":0,"rs":"1\\" onclick=\\"alert(1)","cs":1}') }, null],
            ];
            ctx.sheets[0].config = JSON.parse(
                JSON.stringify({
                    borderInfo: { '0_0': { b: { style: 1, color } }, '0_1': { t: { style: 1, color } } },
                    rowlen: { 0: '20px;background:url(//tracker)' },
                    columnlen: { 0: '50" onclick="alert(1)', 1: '60px;background:url(//tracker)' },
                }),
            );
            const html = copied(loaded(ctx), [{ row: [0, 0], column: [0, 1] }])?.html ?? '';
            expect(html).not.toMatch(/url|onmouseover|onclick/);
            expect(html).toContain('border-bottom:1px solid transparent;');
            expect(html).toContain('height:20px;');
            expect(html).toContain('<colgroup width="100px"></colgroup><colgroup width="100px"></colgroup>');
        }
    });

    test('plain borders, track sizes and spans still serialise', () => {
        const ctx = contextFactory() as SheetsContext;
        ctx.sheets[0].data = [[{ v: 'x', m: 'x', mc: { r: 0, c: 0, rs: 1, cs: 2 } }, { mc: { r: 0, c: 0 } }]];
        ctx.sheets[0].config = {
            borderInfo: { '0_0': { b: { style: 8, color: 'rgb(255, 0, 0)' } } },
            rowlen: { 0: 30 },
            columnlen: { 0: 50, 1: 60 },
            merge: { '0_0': { r: 0, c: 0, rs: 1, cs: 2 } },
        };
        const html = copied(loaded(ctx), [{ row: [0, 0], column: [0, 1] }])?.html ?? '';
        expect(html).toContain('<colgroup width="50px"></colgroup><colgroup width="60px"></colgroup>');
        expect(html).toContain('rowspan="1" colspan="2"');
        expect(html).toContain('height:30px;');
        expect(html).toContain('border-bottom:2px solid #ff0000;');
    });
});

// text/plain is what a paste outside a spreadsheet reads (a chart's Edit data grid, a text editor),
// so it carries the grid as Google writes it: tabs between cells, newlines between rows.
describe('state/modules/selection — copy', () => {
    test('writes the selected cells as TSV on text/plain', () => {
        const ctx = contextFactory() as SheetsContext;
        ctx.sheets[0].data = [
            [{ v: 'Month', m: 'Month' }, { v: 'North', m: 'North' }, null, null],
            [{ v: 'Jan', m: 'Jan' }, { v: 10, m: '10', ct: { fa: 'General', t: 'n' } }, null, null],
            [{ v: 'two\nlines', m: 'two\nlines' }, null, null, null],
        ];
        ctx.selections = [{ row: [0, 2], column: [0, 1], row_focus: 0, column_focus: 0 }];
        copy(loaded(ctx));
        expect(consumePendingCopy()?.plainText).toBe('Month\tNorth\nJan\t10\n"two\nlines"\t');
    });

    // The Eigen text item is read as text, not parsed as TSV, so it carries no quotes; a quote inside a cell
    // isn't quoted on text/plain either, as Google writes it.
    test('the Eigen text item carries the cells unquoted', () => {
        const ctx = contextFactory() as SheetsContext;
        ctx.sheets[0].data = [
            [{ v: '12" pizza', m: '12" pizza' }, { v: '"Hi"', m: '"Hi"' }, null, null],
            [{ v: 'two\nlines', m: 'two\nlines' }, null, null, null],
        ];
        ctx.selections = [{ row: [0, 1], column: [0, 1], row_focus: 0, column_focus: 0 }];
        copy(loaded(ctx));
        const pending = consumePendingCopy();
        expect(pending?.plainText).toBe('12" pizza\t"""Hi"""\n"two\nlines"\t');
        expect(pending?.cellText).toBe('12" pizza\t"Hi"\ntwo\nlines\t');
    });
});

test('normalizeSelection backfills a one-element range, so the name box reads A1, not A1:NaN', () => {
    const ctx = contextFactory() as SheetsContext;
    const [selection] = normalizeSelection(ctx, [{ row: [0], column: [0] }]);
    expect(rangeLabel(ctx, ctx.currentSheetId, selection)).toBe('A1');
});

// The version before still reads the selections it holds, and a reader keyed on them must not render for nothing.
test('normalizeSelection writes into no selection: a changed one is a new object, an unchanged list is the list given', () => {
    const ctx = contextFactory() as SheetsContext;
    const given = [{ row: [0, 0], column: [0, 0] }];
    const [first] = given;
    const normalized = normalizeSelection(ctx, given);
    expect(first).toEqual({ row: [0, 0], column: [0, 0] });
    expect(normalized).not.toBe(given);
    expect(normalized[0]).toMatchObject({ row_focus: 0, column_focus: 0, left: 0, top: 0 });
    expect(normalizeSelection(ctx, normalized)).toBe(normalized);
    const moved = normalizeSelection(ctx, [normalized[0], { row: [1, 1], column: [1, 1] }]);
    expect(moved[0]).toBe(normalized[0]);
});

test.each<[string, Parameters<typeof activeCell>[0], ReturnType<typeof activeCell>]>([
    ['no selection', undefined, null],
    ['no range', [], null],
    [
        "the last range's focus",
        [
            { row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 },
            { row: [2, 5], column: [1, 3], row_focus: 4, column_focus: 2 },
        ],
        { row: 4, column: 2 },
    ],
    ["the last range's top-left cell, as it has no focus", [{ row: [2, 5], column: [1, 3] }], { row: 2, column: 1 }],
])('the active cell of %s', (_name, selections, cell) => {
    expect(activeCell(selections)).toEqual(cell);
});

describe('state/modules/selection — shift and arrow', () => {
    // A1:B1 is merged, and the selection A1:D1 has its focus on the far end, so shift and right shrinks it from the left.
    test('shrinking past a merge stops on the next column, as shrinking down does', () => {
        const row = () => [{ mc: { r: 0, c: 0, rs: 1, cs: 2 } }, { mc: { r: 0, c: 0 } }, {}, {}, {}, {}];
        const ctx = contextFactory() as SheetsContext;
        ctx.sheets[0].data = [row(), [null, null, null, null, null, null]];
        ctx.sheets[0].config = { merge: { '0_0': { r: 0, c: 0, rs: 1, cs: 2 } } };
        ctx.visibledatarow = [20, 40];
        ctx.visibledatacolumn = [100, 200, 300, 400, 500, 600];
        ctx.selections = [{ row: [0, 0], column: [0, 3], row_focus: 0, column_focus: 3 }];
        moveHighlightRange(loaded(ctx), 'right', 1);
        expect(ctx.selections[0].column).toEqual([2, 3]);
    });
});
