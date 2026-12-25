import { describe, expect, test } from 'bun:test';
import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import type { BorderSide } from '@workspace/lib/sheets';
import type { Op, Run } from '@workspace/lib/sheets/ops';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Workbook } from '../../../engine/book/workbook';
import type { Context } from '../../../state/context';
import { showLinkCard } from '../../../state/modules/hyperlink';
import { removeLink, saveLink } from '../../../state/writers/links';
import {
    clearFormat,
    drawBorders,
    formatCells,
    mergeCells,
    paintFormat,
    toggleLook,
} from '../../../state/writers/looks';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { listRule } from '../factories/validations';

installHappyDom();

const SIDE: BorderSide = { style: 1, color: '#000000' };
const RED: BorderSide = { style: 2, color: '#ff0000' };
const LINK = { type: 'webpage', address: 'https://eigen.is' } as const;
// A filter over A1:D10 that leaves out row 5, beside row 3 hidden by hand.
const FILTERED: Partial<SheetSpec> = {
    rows: [[[2, 2], { hidden: 1 }]],
    records: {
        filter: { f: { rect: [0, 0, 9, 3] } },
        filterColumn: { c: { filter: 'f', column: 0, rows: [[4, 4]] } },
    },
};

// A grid that may edit over a workbook, its selection the rectangle given, and the door of a test: each batch applied
// is kept, read as the wire reads it and landed on the workbook, computed.
function grid(spec: SheetSpec, ...others: SheetSpec[]) {
    const book: Workbook = workbookOf(spec, ...others);
    const ctx: Context = bookContext(book, { allowEdit: true });
    const batches: Op[][] = [];
    const apply = (ops: Op[]) => {
        const batch = readEntry(JSON.stringify({ g: book.g, now: 45_000, seed: 1, ops }));
        if (!batch) throw new Error(`no batch on the wire: ${JSON.stringify(ops)}`);
        batches.push(ops);
        applyOps(book, batch.ops);
        book.engine.recalc();
        return true;
    };
    const select = (...rects: [number, number, number, number][]) => {
        ctx.selections = rects.map(([top, left, bottom, right]) => ({
            row: [top, bottom],
            column: [left, right],
            row_focus: top,
            column_focus: left,
        }));
    };
    return { ctx, apply, batches, select, sheet: () => reader(book).sheets()[0] };
}

// A canvas whose every character is 0.7 px wide and 0.8 px tall above the baseline per point of its font's size, and 3
// px below, in place of the grid's own.
function measuring(ctx: Context) {
    const context = {
        font: '',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        save: () => {},
        restore: () => {},
        measureText: (text: string) => ({
            width: text.length * 0.7 * Number(/([\d.]+)pt/.exec(context.font)?.[1] ?? 10),
            actualBoundingBoxAscent: 0.8 * Number(/([\d.]+)pt/.exec(context.font)?.[1] ?? 10),
            actualBoundingBoxDescent: 3,
        }),
    };
    Object.assign(ctx.getRefs().canvas, { current: { getContext: () => context } });
}

// The open editor on a cell, showing `html` with the characters from `start` to `end` of its text selected.
function editing(ctx: Context, row: number, column: number, html: string, start: number, end: number) {
    const input = document.createElement('div');
    input.innerHTML = html;
    document.body.append(input);
    Object.assign(ctx.getRefs().cellInput, { current: input });
    ctx.editingCellPosition = [row, column];
    const text = input.firstChild ?? input;
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, end);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    return input;
}

describe('formatCells', () => {
    test('sets a key over the selection as one format, and a key given as undefined clears it', () => {
        const { ctx, apply, batches, select, sheet } = grid({ id: 'S', looks: [['A1:B2', { bg: '#ff0000' }]] });
        select([0, 0, 1, 0]);
        formatCells(ctx, apply, { fc: '#00ff00' });
        expect([sheet().look(0, 0).fc, sheet().look(1, 0).fc, sheet().look(0, 1).fc]).toEqual([
            '#00ff00',
            '#00ff00',
            undefined,
        ]);
        formatCells(ctx, apply, { bg: undefined });
        expect([sheet().look(1, 0).bg, sheet().look(1, 1).bg]).toEqual([undefined, '#ff0000']);
        expect(batches.map((ops) => ops.map((op) => op.kind))).toEqual([['format'], ['format']]);
    });

    // As in Excel and Google Sheets.
    test('skips the rows the filter leaves out and writes a row hidden by hand', () => {
        const { ctx, apply, select, sheet } = grid({ id: 'S', ...FILTERED });
        select([0, 0, 5, 0]);
        formatCells(ctx, apply, { bl: 1 });
        expect([0, 1, 2, 3, 4, 5].map((row) => sheet().look(row, 0).bl)).toEqual([1, 1, 1, 1, undefined, 1]);
    });

    test('ranges that overlap write each cell once, so the door takes the batch', () => {
        const { ctx, apply, batches, select, sheet } = grid({ id: 'S' });
        select([0, 0, 2, 2], [1, 1, 3, 3]);
        formatCells(ctx, apply, { it: 1 });
        expect(batches).toHaveLength(1);
        expect([sheet().look(1, 1).it, sheet().look(3, 3).it, sheet().look(3, 0).it]).toEqual([1, 1, undefined]);
    });

    test('a whole column or row selected formats it to the grid end, as Excel does', () => {
        const { ctx, apply, sheet } = grid({ id: 'S' });
        ctx.selections = [
            { row: [0, 99], column: [1, 1], column_select: true },
            { row: [4, 4], column: [0, 25], row_select: true },
        ];
        formatCells(ctx, apply, { ht: 0 });
        expect([sheet().look(GRID_ROWS - 1, 1).ht, sheet().look(4, GRID_COLUMNS - 1).ht]).toEqual([0, 0]);
        expect(sheet().look(5, 2).ht).toBeUndefined();
    });

    test('a read-only grid takes no format', () => {
        const { ctx, apply, batches, select } = grid({ id: 'S' });
        select([0, 0, 0, 0]);
        ctx.allowEdit = false;
        formatCells(ctx, apply, { bl: 1 });
        clearFormat(ctx, apply);
        drawBorders(ctx, apply, 'border-all', SIDE);
        mergeCells(ctx, apply, 'merge-all');
        expect(batches).toEqual([]);
    });

    test('a number format changes what a number shows, General is no format, and a text result stays text', () => {
        const { ctx, apply, select, sheet } = grid({ id: 'S', cells: { A1: 1234.5, A2: { f: '="x"' } } });
        select([0, 0, 1, 0]);
        formatCells(ctx, apply, { fa: '#,##0.00' });
        expect([sheet().display(0, 0), sheet().display(1, 0)]).toEqual(['1,234.50', 'x']);
        formatCells(ctx, apply, { fa: undefined });
        expect([sheet().display(0, 0), sheet().look(0, 0).fa]).toEqual(['1234.5', undefined]);
    });

    test.each([
        ['#,##0.00', '1,234.50'],
        ['0.00%', '123450.00%'],
        ['0.00E+00', '1.23E+03'],
        ['@', '1234.5'],
    ])('the number format %p shows 1234.5 as %p, and the cell still holds the number', (fa, shown) => {
        const { ctx, apply, select, sheet } = grid({ id: 'S', cells: { A1: 1234.5 } });
        select([0, 0, 0, 0]);
        formatCells(ctx, apply, { fa });
        expect([sheet().display(0, 0), sheet().value(0, 0)]).toEqual([shown, 1234.5]);
    });

    test('a rich cell takes a text style in all its runs', () => {
        const runs = [{ v: 'a', bl: 1 }, { v: 'b' }] as const;
        const { ctx, apply, select, sheet } = grid({ id: 'S', cells: { A1: { s: [...runs] } } });
        select([0, 0, 0, 0]);
        formatCells(ctx, apply, { fc: '#00ff00' });
        expect(sheet().content(0, 0)?.s).toEqual([
            { v: 'a', bl: 1, fc: '#00ff00' },
            { v: 'b', fc: '#00ff00' },
        ]);
    });

    describe('in the open editor', () => {
        test('a text style formats the characters it selects, and writes no cell', () => {
            const { ctx, apply, batches, select, sheet } = grid({ id: 'S', cells: { A1: 'abc' } });
            select([0, 0, 0, 0]);
            const input = editing(ctx, 0, 0, 'abc', 1, 2);
            toggleLook(ctx, apply, 'bl');
            expect(batches).toEqual([]);
            expect(input.innerHTML).toBe(
                '<span class="sheet-input-span" style="">a</span>' +
                    '<span class="sheet-input-span" style="font-weight:bold">b</span>' +
                    '<span class="sheet-input-span" style="">c</span>',
            );
            toggleLook(ctx, apply, 'bl');
            expect(input.textContent).toBe('abc');
            expect(input.innerHTML).not.toContain('bold');
            expect(sheet().look(0, 0).bl).toBeUndefined();
        });

        test('a key that is no text style, and any key on a formula, formats the cell', () => {
            const { ctx, apply, batches, select, sheet } = grid({ id: 'S' });
            select([0, 0, 0, 0]);
            editing(ctx, 0, 0, 'abc', 0, 1);
            formatCells(ctx, apply, { bg: '#ff0000' });
            editing(ctx, 0, 0, '=1+2', 0, 1);
            toggleLook(ctx, apply, 'bl');
            expect(batches).toHaveLength(2);
            expect(sheet().look(0, 0)).toEqual({ bg: '#ff0000', bl: 1 });
        });
    });

    describe('the row fit', () => {
        const long = 'one two three four five six seven eight nine ten';

        test('wrap grows the rows whose text then wraps, formats first, in the one batch', () => {
            const { ctx, apply, batches, select, sheet } = grid({
                id: 'S',
                cells: { A1: long, A2: 'one', A4: long, B4: `${long} ${long}` },
                columns: [[[0, 1], { size: 73 }]],
                rows: [[[3, 3], { size: 20, custom: 1 }]],
            });
            measuring(ctx);
            select([0, 0, 3, 1]);
            formatCells(ctx, apply, { tb: '2' });
            expect(batches).toHaveLength(1);
            expect(batches[0].map((op) => op.kind)).toEqual(['format', 'format']);
            expect(sheet().row(0).size ?? 0).toBeGreaterThan(40);
            expect([sheet().row(1).size, sheet().row(3).size]).toEqual([undefined, 20]);
        });

        test('Clip and Overflow grow no row, and a new font size grows a wrapped one', () => {
            const { ctx, apply, batches, select, sheet } = grid({
                id: 'S',
                cells: { A1: long, A2: long },
                looks: [['A2', { tb: '2' }]],
                columns: [[[0, 0], { size: 73 }]],
            });
            measuring(ctx);
            select([0, 0, 0, 0]);
            formatCells(ctx, apply, { tb: '0' });
            formatCells(ctx, apply, { tb: undefined });
            select([1, 0, 1, 0]);
            formatCells(ctx, apply, { fs: 14 });
            expect(batches.map((ops) => ops.length)).toEqual([1, 1, 2]);
            expect(sheet().row(0).size).toBeUndefined();
            expect(sheet().row(1).size ?? 0).toBeGreaterThan(40);
        });

        // As Excel, Google Sheets and the old grid grow a row for a larger font, and Excel fits it back down.
        test('a font size grows the rows of text that does not wrap, as one format of each height, and back down', () => {
            const { ctx, apply, batches, select, sheet } = grid({
                id: 'S',
                cells: { A1: 'a', A2: 'b', A4: 'c', B5: 'd' },
                rows: [[[3, 3], { size: 20, custom: 1 }]],
            });
            measuring(ctx);
            select([0, 0, 4, 1]);
            formatCells(ctx, apply, { fs: 36 });
            expect(batches[0].slice(1)).toEqual([
                {
                    kind: 'format',
                    sheet: 'S',
                    lines: 'rows',
                    spans: [
                        [0, 1],
                        [4, 4],
                    ],
                    set: { size: 56 },
                },
            ]);
            expect([0, 1, 2, 3, 4].map((row) => sheet().row(row).size)).toEqual([56, 56, undefined, 20, 56]);
            select([0, 0, 0, 0]);
            formatCells(ctx, apply, { fs: 18 });
            select([1, 0, 1, 0]);
            clearFormat(ctx, apply);
            expect([sheet().row(0).size, sheet().row(1).size]).toEqual([29, undefined]);
        });

        test('Wrap turned off takes a row it grew back down', () => {
            const long = 'one two three four five six seven eight nine ten';
            const { ctx, apply, select, sheet } = grid({
                id: 'S',
                cells: { A1: long },
                columns: [[[0, 0], { size: 73 }]],
            });
            measuring(ctx);
            select([0, 0, 0, 0]);
            formatCells(ctx, apply, { tb: '2' });
            expect(sheet().row(0).size ?? 0).toBeGreaterThan(40);
            formatCells(ctx, apply, { tb: '1' });
            expect(sheet().row(0).size).toBeUndefined();
        });

        test('a rich cell is measured in the runs the format leaves it', () => {
            const { ctx, apply, select, sheet } = grid({
                id: 'S',
                cells: {
                    A1: {
                        s: [
                            { v: 'ab cd ', fs: 6 },
                            { v: 'ef', fs: 6, bl: 1 },
                        ],
                    },
                },
                looks: [['A1', { tb: '2' }]],
                columns: [[[0, 0], { size: 73 }]],
            });
            measuring(ctx);
            select([0, 0, 0, 0]);
            formatCells(ctx, apply, { fs: 30 });
            expect(sheet().row(0).size ?? 0).toBeGreaterThan(30);
        });
    });
});

describe('toggleLook', () => {
    test('turns a style on over the selection, and off where all of it has it', () => {
        const { ctx, apply, select, sheet } = grid({ id: 'S', looks: [['A1', { un: 1 }]] });
        select([0, 0, 1, 0]);
        toggleLook(ctx, apply, 'un');
        expect([sheet().look(0, 0).un, sheet().look(1, 0).un]).toEqual([1, 1]);
        toggleLook(ctx, apply, 'un');
        expect([sheet().look(0, 0), sheet().look(1, 0)]).toEqual([{}, {}]);
    });

    test('a row the filter leaves out does not count', () => {
        const { ctx, apply, select, sheet } = grid({
            id: 'S',
            ...FILTERED,
            looks: [
                ['A1:A4', { cl: 1 }],
                ['A6', { cl: 1 }],
            ],
        });
        select([0, 0, 5, 0]);
        toggleLook(ctx, apply, 'cl');
        expect(sheet().look(0, 0).cl).toBeUndefined();
    });
});

describe('clearFormat', () => {
    test('takes every key of the look, borders too, and keeps the value, the link and the comment', () => {
        const { ctx, apply, select, sheet } = grid({
            id: 'S',
            cells: { A1: { v: 'a', link: LINK } },
            looks: [['A1:B1', { bl: 1, fa: '0.00', bg: '#ff0000', bdt: SIDE, bdd: SIDE }]],
            records: { comment: { k: { row: 0, column: 0 } } },
        });
        select([0, 0, 0, 0]);
        clearFormat(ctx, apply);
        expect(sheet().look(0, 0)).toEqual({});
        expect(sheet().content(0, 0)).toEqual({ v: 'a', link: LINK });
        expect(sheet().comments(0, 0)).toEqual(['k']);
        expect(sheet().look(0, 1).bl).toBe(1);
    });
});

describe('drawBorders', () => {
    // The sides each cell of A1:C3 holds, as the letters of its look's keys.
    function sides(sheet: () => ReturnType<ReturnType<typeof grid>['sheet']>) {
        return [0, 1, 2].map((row) =>
            [0, 1, 2]
                .map((column) => {
                    const look = sheet().look(row, column);
                    return (['bdt', 'bdb', 'bdl', 'bdr', 'bdd'] as const)
                        .filter((key) => look[key])
                        .map((key) => key[2])
                        .join('');
                })
                .join(' '),
        );
    }

    test.each([
        ['border-all', ['tblr tblr', 'tblr tblr', ' ']],
        ['border-outside', ['tl tr', 'bl br', ' ']],
        ['border-inside', [' l', 't tl', ' ']],
        ['border-horizontal', ['b b', 't t', ' ']],
        ['border-vertical', ['r l', 'r l', ' ']],
        ['border-left', ['l ', 'l ', ' ']],
        ['border-right', [' r', ' r', ' ']],
        ['border-top', ['t t', ' ', ' ']],
        ['border-bottom', [' ', 'b b', ' ']],
        ['border-slash', ['d d', 'd d', ' ']],
    ] as const)('%s draws its sides on the cells of A1:B2', (type, expected) => {
        const { ctx, apply, select, sheet } = grid({ id: 'S' });
        select([0, 0, 1, 1]);
        drawBorders(ctx, apply, type, SIDE);
        expect(sides(sheet).map((row) => row.split(' ').slice(0, 2).join(' ').trim())).toEqual(
            [...expected].map((row) => row.trim()),
        );
    });

    test('a single row still gets its horizontal edge, and a single column its vertical one', () => {
        const { ctx, apply, select, sheet } = grid({ id: 'S' });
        select([0, 0, 0, 1]);
        drawBorders(ctx, apply, 'border-horizontal', SIDE);
        select([2, 0, 3, 0]);
        drawBorders(ctx, apply, 'border-vertical', SIDE);
        expect([sheet().look(0, 0).bdb, sheet().look(0, 1).bdb, sheet().look(3, 0).bdr]).toEqual([SIDE, SIDE, SIDE]);
    });

    test('a side on the outer edge replaces the facing side a neighbour holds, and gives none to one without', () => {
        const { ctx, apply, select, sheet } = grid({
            id: 'S',
            looks: [
                ['A1', { bdb: RED }],
                ['C2', { bdl: RED, bg: '#ff0000' }],
                ['B2', { bdr: RED }],
            ],
        });
        select([1, 0, 1, 1]);
        drawBorders(ctx, apply, 'border-outside', SIDE);
        expect([sheet().look(0, 0).bdb, sheet().look(1, 2).bdl, sheet().look(0, 1).bdb]).toEqual([
            SIDE,
            SIDE,
            undefined,
        ]);
        expect([sheet().look(1, 2).bg, sheet().look(2, 0).bdt, sheet().look(1, 1).bdr]).toEqual([
            '#ff0000',
            undefined,
            SIDE,
        ]);
    });

    test('an inner edge leaves the side a cell inside the range holds', () => {
        const { ctx, apply, select, sheet } = grid({ id: 'S', looks: [['A1', { bdr: RED }]] });
        select([0, 0, 0, 1]);
        drawBorders(ctx, apply, 'border-inside', SIDE);
        expect([sheet().look(0, 0).bdr, sheet().look(0, 1).bdl]).toEqual([RED, SIDE]);
    });

    test('border-none clears the range and the facing sides of its neighbours, and nothing past them', () => {
        const { ctx, apply, select, sheet } = grid({
            id: 'S',
            looks: [['A1:D4', { bdt: SIDE, bdb: SIDE, bdl: SIDE, bdr: SIDE, bdd: SIDE }]],
        });
        select([1, 1, 2, 2]);
        drawBorders(ctx, apply, 'border-none', SIDE);
        expect(sheet().look(1, 1)).toEqual({});
        expect(sheet().look(0, 1)).toEqual({ bdt: SIDE, bdl: SIDE, bdr: SIDE, bdd: SIDE });
        expect(sheet().look(1, 0)).toEqual({ bdt: SIDE, bdb: SIDE, bdl: SIDE, bdd: SIDE });
        expect(sheet().look(3, 2)).toEqual({ bdb: SIDE, bdl: SIDE, bdr: SIDE, bdd: SIDE });
        expect(sheet().look(1, 3)).toEqual({ bdt: SIDE, bdb: SIDE, bdr: SIDE, bdd: SIDE });
        expect(sheet().look(0, 0)).toEqual({ bdt: SIDE, bdb: SIDE, bdl: SIDE, bdr: SIDE, bdd: SIDE });
    });

    test('a whole column takes its sides to the grid end as one rectangle each', () => {
        const { ctx, apply, batches, sheet } = grid({ id: 'S' });
        ctx.selections = [{ row: [0, 99], column: [2, 2], column_select: true }];
        drawBorders(ctx, apply, 'border-all', SIDE);
        expect(sheet().look(GRID_ROWS - 1, 2).bdb).toEqual(SIDE);
        expect(JSON.stringify(batches).length).toBeLessThan(1000);
    });
});

describe('paintFormat', () => {
    test('one cell takes the source block, every cell keeping what it holds', () => {
        const { ctx, apply, select, sheet } = grid({
            id: 'S',
            cells: { A1: 1, D1: 'kept', E2: 5 },
            looks: [
                ['A1', { bl: 1, fa: '0.00' }],
                ['B2', { bg: '#ff0000' }],
            ],
        });
        ctx.painterSource = { sheetId: 'S', range: { row: [0, 1], column: [0, 1] } };
        select([0, 3, 0, 3]);
        paintFormat(ctx, apply);
        expect([sheet().look(0, 3), sheet().look(1, 4), sheet().look(0, 4), sheet().look(2, 3)]).toEqual([
            { bl: 1, fa: '0.00' },
            { bg: '#ff0000' },
            {},
            {},
        ]);
        expect([sheet().value(0, 3), sheet().display(1, 4)]).toEqual(['kept', '5']);
    });

    test('tiles over a larger range, skipping the rows the filter leaves out', () => {
        const { ctx, apply, select, sheet } = grid({
            id: 'S',
            ...FILTERED,
            looks: [
                ['F1', { fc: '#111111' }],
                ['F2', { fc: '#222222' }],
            ],
        });
        ctx.painterSource = { sheetId: 'S', range: { row: [0, 1], column: [5, 5] } };
        select([0, 0, 5, 1]);
        paintFormat(ctx, apply);
        expect([0, 1, 2, 3, 4, 5].map((row) => sheet().look(row, 1).fc)).toEqual([
            '#111111',
            '#222222',
            '#111111',
            '#222222',
            undefined,
            '#222222',
        ]);
    });

    test('a source on another sheet paints here, and a rich cell keeps its text', () => {
        const { ctx, apply, select, sheet } = grid(
            { id: 'S', cells: { A1: { s: [{ v: 'x', it: 1 }] } } },
            { id: 'T', looks: [['A1', { bl: 1 }]] },
        );
        ctx.painterSource = { sheetId: 'T', range: { row: [0, 0], column: [0, 0] } };
        select([0, 0, 0, 0]);
        paintFormat(ctx, apply);
        expect(sheet().look(0, 0)).toEqual({ bl: 1 });
        expect(sheet().content(0, 0)?.s).toEqual([{ v: 'x', bl: 1 }]);
    });

    test('carries the rules of its source, onto this sheet from another as new rules', () => {
        const colored = (ranges: [number, number, number, number][], order = 'a0') => ({
            type: 'default' as const,
            conditionName: 'equal' as const,
            ranges,
            order,
            conditionValue: [1],
            look: { bg: '#ff0000' },
        });
        const { ctx, apply, select, sheet } = grid(
            { id: 'S', records: { conditionalFormat: { c: colored([[0, 0, 0, 0]]), there: colored([[1, 2, 1, 2]]) } } },
            { id: 'T', records: { conditionalFormat: { t: colored([[0, 0, 0, 0]]) } } },
        );
        ctx.painterSource = { sheetId: 'S', range: { row: [0, 1], column: [0, 0] } };
        select([0, 2, 3, 2]);
        paintFormat(ctx, apply);
        expect(sheet().records('conditionalFormat').get('c')?.ranges).toEqual([
            [0, 0, 0, 0],
            [0, 2, 0, 2],
            [2, 2, 2, 2],
        ]);
        expect(sheet().records('conditionalFormat').has('there')).toBe(false);
        ctx.painterSource = { sheetId: 'T', range: { row: [0, 0], column: [0, 0] } };
        select([5, 5, 5, 5]);
        paintFormat(ctx, apply);
        const made = [...sheet().records('conditionalFormat')].filter(([id]) => id !== 'c');
        expect(made.map(([, rule]) => rule.ranges)).toEqual([[[5, 5, 5, 5]]]);
    });

    test('carries a rule that lies under only the last row of its source', () => {
        const list = listRule(['a', 'b']);
        const { ctx, apply, select, sheet } = grid({
            id: 'S',
            records: { validation: { v: { ranges: [[1, 0, 1, 0]], order: 'a0', rule: list } } },
        });
        ctx.painterSource = { sheetId: 'S', range: { row: [0, 1], column: [0, 0] } };
        select([0, 2, 0, 2]);
        paintFormat(ctx, apply);
        expect(sheet().records('validation').get('v')?.ranges).toEqual([
            [1, 0, 1, 0],
            [1, 2, 1, 2],
        ]);
    });

    test('takes the painted cells out of a rule met only at the last of them', () => {
        const list = listRule(['a', 'b']);
        const { ctx, apply, select, sheet } = grid({
            id: 'S',
            records: { validation: { v: { ranges: [[4, 4, 4, 4]], order: 'a0', rule: list } } },
        });
        ctx.painterSource = { sheetId: 'S', range: { row: [0, 0], column: [0, 0] } };
        select([2, 2, 4, 4]);
        paintFormat(ctx, apply);
        expect(sheet().records('validation').has('v')).toBe(false);
    });

    test('lands its rules on the rows it paints, past the rows the filter leaves out', () => {
        const list = listRule(['a', 'b']);
        const { ctx, apply, select, sheet } = grid({
            id: 'S',
            ...FILTERED,
            records: { ...FILTERED.records, validation: { v: { ranges: [[0, 5, 0, 5]], order: 'a0', rule: list } } },
        });
        ctx.painterSource = { sheetId: 'S', range: { row: [0, 0], column: [5, 5] } };
        select([0, 1, 5, 1]);
        paintFormat(ctx, apply);
        expect(sheet().records('validation').get('v')?.ranges).toEqual([
            [0, 5, 0, 5],
            [0, 1, 3, 1],
            [5, 1, 5, 1],
        ]);
    });

    test('a source block that would land over part of a merge paints nothing', () => {
        const { ctx, apply, batches, select } = grid({ id: 'S', looks: [['A1:B2', { bl: 1 }]], merges: ['E2:F2'] });
        ctx.painterSource = { sheetId: 'S', range: { row: [0, 1], column: [0, 1] } };
        select([0, 3, 0, 3]);
        paintFormat(ctx, apply);
        expect(batches).toEqual([]);
    });
});

describe('mergeCells', () => {
    test.each([
        ['merge-all', [[0, 0, 1, 1]]],
        [
            'merge-horizontal',
            [
                [0, 0, 0, 1],
                [1, 0, 1, 1],
            ],
        ],
        [
            'merge-vertical',
            [
                [0, 0, 1, 0],
                [0, 1, 1, 1],
            ],
        ],
    ] as const)('%s merges A1:B2, and Unmerge takes the merges back', (type, merges) => {
        const { ctx, apply, select, sheet } = grid({ id: 'S' });
        select([0, 0, 1, 1]);
        mergeCells(ctx, apply, type);
        expect([...sheet().records('merge').values()].map(({ rect }) => rect)).toEqual([...merges]);
        mergeCells(ctx, apply, 'merge-cancel');
        expect(sheet().records('merge').size).toBe(0);
    });

    test('keeps the first value in reading order in the corner, a formula naming the cells it named', () => {
        const { ctx, apply, select, sheet } = grid({ id: 'S', cells: { B1: { f: '=D1*2' }, A2: 'gone', D1: 4 } });
        select([0, 0, 1, 1]);
        mergeCells(ctx, apply, 'merge-all');
        expect([sheet().formula(0, 0), sheet().value(0, 0)]).toEqual(['=D1*2', 8]);
        expect([sheet().content(0, 1), sheet().content(1, 0)]).toEqual([null, null]);
    });

    test('keeps the link of the cell whose value it keeps, and a corner that holds a value keeps its own', () => {
        const { ctx, apply, select, sheet } = grid({
            id: 'S',
            cells: { B1: { v: 'b', link: LINK }, A3: 'a', B3: 'b' },
        });
        select([0, 0, 0, 1], [2, 0, 2, 1]);
        mergeCells(ctx, apply, 'merge-all');
        expect([sheet().content(0, 0), sheet().content(2, 0), sheet().content(2, 1)]).toEqual([
            { v: 'b', link: LINK },
            { v: 'a' },
            null,
        ]);
    });

    test('a rich text it keeps keeps its runs', () => {
        const runs: Run[] = [{ v: 'a', bl: 1 }, { v: 'b' }];
        const { ctx, apply, select, sheet } = grid({ id: 'S', cells: { B1: { s: runs } } });
        select([0, 0, 0, 1]);
        mergeCells(ctx, apply, 'merge-all');
        expect(sheet().content(0, 0)).toEqual({ s: runs });
    });

    test("the cells it covers wear the corner's look, keeping their own borders", () => {
        const { ctx, apply, select, sheet } = grid({
            id: 'S',
            looks: [
                ['A1', { bg: '#ff0000', bdl: SIDE }],
                ['B1', { it: 1, bdr: RED }],
            ],
        });
        select([0, 0, 0, 1]);
        mergeCells(ctx, apply, 'merge-all');
        expect(sheet().look(0, 1)).toEqual({ bg: '#ff0000', bdr: RED });
    });

    test('a range that holds a merge unmerges it, whatever was asked', () => {
        const { ctx, apply, select, sheet } = grid({ id: 'S', merges: ['B2:C3'] });
        select([0, 0, 3, 3]);
        mergeCells(ctx, apply, 'merge-all');
        expect(sheet().records('merge').size).toBe(0);
    });

    test('ranges that overlap, or a range that cuts a merge in two, merge nothing and say why', () => {
        const overlapping = grid({ id: 'S' });
        overlapping.select([0, 0, 1, 1], [1, 1, 2, 2]);
        mergeCells(overlapping.ctx, overlapping.apply, 'merge-all');
        expect(overlapping.batches).toEqual([]);
        expect(overlapping.ctx.warning).toBe('Cannot merge ranges that overlap.');
        const { ctx, apply, batches, select } = grid({ id: 'S', merges: ['B2:C3'] });
        select([0, 0, 1, 1]);
        mergeCells(ctx, apply, 'merge-horizontal');
        expect(batches).toEqual([]);
        expect(ctx.warning).toBe('Cannot merge part of a merged cell. Select all of it, or unmerge it first.');
    });

    test('Unmerge takes off every merge the ranges meet, one they cut in two too, and a single cell is no merge', () => {
        const { ctx, apply, batches, select, sheet } = grid({ id: 'S', merges: ['B2:C3'] });
        select([5, 5, 5, 5]);
        mergeCells(ctx, apply, 'merge-all');
        expect(batches).toEqual([]);
        select([0, 0, 1, 1], [1, 1, 1, 1]);
        mergeCells(ctx, apply, 'merge-cancel');
        expect(sheet().records('merge').size).toBe(0);
        expect(ctx.warning).toBeUndefined();
    });
});

describe('links', () => {
    const card = { sheetId: 'S', originAddress: '' };
    // A grid whose link dialog is open on A1, or on `row` once `openOn` moves it there.
    const linkGrid = (...specs: Parameters<typeof grid>) => {
        const made = grid(...specs);
        const openOn = (row: number) => {
            made.ctx.linkTarget = { sheetId: 'S', range: { row: [row, row], column: [0, 0] } };
        };
        openOn(0);
        return { ...made, openOn };
    };

    test('a web address is saved without the spaces around it, blue and underlined, and the card closes', () => {
        const { ctx, apply, batches, sheet } = linkGrid({ id: 'S', cells: { A1: 'a' } });
        const position = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
        ctx.linkCard = {
            ...card,
            r: 0,
            c: 0,
            rc: '0_0',
            originText: 'a',
            originType: 'webpage',
            position,
            isEditing: true,
        };
        saveLink(ctx, apply, card, 'a', 'webpage', '  eigen.is  ');
        expect(sheet().content(0, 0)).toEqual({ v: 'a', link: { type: 'webpage', address: 'eigen.is' } });
        expect(sheet().look(0, 0)).toEqual({ fc: '#0000ff', un: 1 });
        expect(ctx.linkCard).toBeUndefined();
        expect(batches).toHaveLength(1);
    });

    test('text unchanged keeps a number and a rich cell, and new text writes over them plain', () => {
        const { ctx, apply, sheet, openOn } = linkGrid({ id: 'S', cells: { A1: 42, A2: { s: [{ v: 'x', bl: 1 }] } } });
        saveLink(ctx, apply, card, '42', LINK.type, LINK.address);
        openOn(1);
        saveLink(ctx, apply, card, 'x', LINK.type, LINK.address);
        expect([sheet().value(0, 0), sheet().content(1, 0)?.s]).toEqual([
            42,
            [{ v: 'x', bl: 1, fc: '#0000ff', un: 1 }],
        ]);
        saveLink(ctx, apply, card, 'new', LINK.type, LINK.address);
        expect(sheet().content(1, 0)).toEqual({ v: 'new', link: LINK });
    });

    // Typed again, a name would find "Data" for "Data ", or the sheet a peer named "Old" after the card opened.
    test.each([
        ['beside a sheet whose name differs by a space', 'Data ', 'Data', 'Data '],
        ['after a peer renamed it', 'New', 'Old', 'Old'],
    ])('new text keeps the stored link to a sheet %s', (_, name, other, shownAtOpen) => {
        const { ctx, apply, sheet } = linkGrid({ id: 'S', cells: { A1: 'a' } }, { id: 'T', name }, { name: other });
        const linked = { ...card, originAddress: shownAtOpen, originLink: { type: 'sheet', sheet: 'T' } as const };
        saveLink(ctx, apply, linked, 'b', 'sheet', shownAtOpen);
        expect(sheet().content(0, 0)).toEqual({ v: 'b', link: { type: 'sheet', sheet: 'T' } });
    });

    test('an empty address saves nothing', () => {
        const { ctx, apply, batches } = linkGrid({ id: 'S' });
        expect(saveLink(ctx, apply, card, 'a', 'webpage', '   ')).toBe(false);
        expect(batches).toEqual([]);
    });

    test('a save says whether the workbook took it', () => {
        const { ctx, apply } = linkGrid({ id: 'S' });
        expect(saveLink(ctx, () => false, card, 'a', LINK.type, LINK.address)).toBe(false);
        expect(saveLink(ctx, apply, card, 'a', LINK.type, LINK.address)).toBe(true);
    });

    test('a removal takes only the link and its look', () => {
        const { ctx, apply, batches, sheet } = linkGrid({
            id: 'S',
            cells: { A1: { v: 'a', link: LINK } },
            looks: [['A1', { fc: '#0000ff', un: 1, bl: 1 }]],
        });
        showLinkCard(ctx, 0, 0);
        removeLink(ctx, apply);
        expect([sheet().content(0, 0), sheet().look(0, 0)]).toEqual([{ v: 'a' }, { bl: 1 }]);
        expect(batches).toEqual([
            [{ kind: 'format', sheet: 'S', ranges: [[0, 0, 0, 0]], clear: ['link', 'fc', 'un'] }],
        ]);
    });
});
