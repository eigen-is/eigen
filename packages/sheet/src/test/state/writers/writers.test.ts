// The three writers in the editor's terms: what a person typed, a line inserted or deleted, a block filled. Each
// writer's batch is read as the wire reads it and landed on the workbook the context reads, so a test sees what the
// cells then hold, show and wear, and what the batch said.

import { describe, expect, test } from 'bun:test';
import { SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import type { Op } from '@workspace/lib/sheets/ops';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Workbook } from '../../../engine/book/workbook';
import type { Context } from '../../../state/context';
import { onDropCellSelect, onDropCellSelectEnd } from '../../../state/modules/drop-cell';
import { runStyleOf, runsHtml } from '../../../state/modules/inline-string';
import { fill } from '../../../state/writers/blocks';
import { deleteLines, insertLines } from '../../../state/writers/lines';
import { commitEdit, typeCell } from '../../../state/writers/typing';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { dragFill, gridElements } from '../factories/grid-dom';

installHappyDom();

// A grid that may edit over a workbook, and the door of a test: each batch applied is kept, read as the wire reads
// it and landed on the workbook, computed.
function grid(...specs: SheetSpec[]) {
    const book: Workbook = workbookOf(...specs);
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
    return { ctx, apply, batches, sheet: () => reader(book).sheets()[0] };
}

// A canvas whose every character is 7 px wide and 0.8 px tall a point of its font's size above the baseline, 3 px
// below, or 30 px above where the text holds one of the `tall` characters, in place of the grid's own.
function measuring(ctx: Context, tall = '') {
    const context = {
        font: '',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        save: () => {},
        restore: () => {},
        measureText: (text: string) => ({
            width: text.length * 7,
            actualBoundingBoxAscent: [...tall].some((character) => text.includes(character))
                ? 30
                : 0.8 * Number(/([\d.]+)pt/.exec(context.font)?.[1] ?? 10),
            actualBoundingBoxDescent: 3,
        }),
    };
    Object.assign(ctx.getRefs().canvas, { current: { getContext: () => context } });
}

describe('typeCell', () => {
    test.each([
        ['12', 12, '12', undefined],
        ['-3.5', -3.5, '-3.5', undefined],
        ['0.125', 0.125, '0.125', undefined],
        ['TRUE', true, 'TRUE', undefined],
        ['north', 'north', 'north', undefined],
        ['12%', 0.12, '12%', '0%'],
        ['1,234.50', 1234.5, '1,234.50', '#,##0.00'],
    ] as const)('typed %p is held as %p, shown as %p', (typed, value, shown, fa) => {
        const { ctx, apply, sheet } = grid({ id: 'S' });
        typeCell(ctx, apply, 1, 2, typed);
        expect(sheet().value(1, 2)).toBe(value);
        expect(sheet().display(1, 2)).toBe(shown);
        expect(sheet().look(1, 2).fa).toBe(fa);
    });

    test('a typed date is held as its serial in a date format', () => {
        const { ctx, apply, sheet } = grid({ id: 'S' });
        typeCell(ctx, apply, 0, 0, '2026-01-05');
        expect(sheet().date(0, 0)).toBe(46027);
        expect(sheet().display(0, 0)).toBe('2026-01-05');
    });

    test('a typed error is an error, and a text behind a quote is that text, marked', () => {
        const { ctx, apply, sheet } = grid({ id: 'S' });
        typeCell(ctx, apply, 0, 0, '#N/A');
        expect(sheet().content(0, 0)).toEqual({ v: '#N/A', e: 1 });
        typeCell(ctx, apply, 1, 0, "'007");
        expect(sheet().content(1, 0)).toEqual({ v: '007', qp: 1 });
    });

    test('a number typed into a cell that has a format keeps that format', () => {
        const { ctx, apply, sheet, batches } = grid({ id: 'S', looks: [['A1', { fa: '0.00' }]] });
        typeCell(ctx, apply, 0, 0, '12%');
        expect(sheet().display(0, 0)).toBe('0.12');
        expect(batches[0].map((op) => op.kind)).toEqual(['input']);
    });

    test('a cell in the text format holds what was typed as text, a formula too, and nothing empties it', () => {
        const { ctx, apply, sheet, batches } = grid({ id: 'S', looks: [['A1:A2', { fa: '@' }]] });
        typeCell(ctx, apply, 0, 0, '12');
        expect(sheet().value(0, 0)).toBe('12');
        typeCell(ctx, apply, 0, 0, '=1+2');
        expect([sheet().value(0, 0), sheet().formula(0, 0)]).toEqual(['=1+2', null]);
        typeCell(ctx, apply, 1, 0, '');
        expect(batches).toHaveLength(2);
    });

    test('an impossible date or time is held as its text, so its batch lands', () => {
        const { ctx, apply, sheet } = grid({ id: 'S' });
        typeCell(ctx, apply, 0, 0, '2020-00-00');
        typeCell(ctx, apply, 1, 0, '2020-01-01 13:00 PM');
        expect([sheet().content(0, 0), sheet().content(1, 0)]).toEqual([
            { v: '2020-00-00' },
            { v: '2020-01-01 13:00 PM' },
        ]);
    });

    test('every error literal a formula knows is typed as that error', () => {
        const { ctx, apply, sheet } = grid({ id: 'S' });
        typeCell(ctx, apply, 0, 0, '#FIELD!');
        expect(sheet().content(0, 0)).toEqual({ v: '#FIELD!', e: 1 });
    });

    test('a typed formula is stored by the distance to its cells and computed', () => {
        const { ctx, apply, sheet, batches } = grid({ id: 'S', cells: { A1: 2, A2: 3 } });
        typeCell(ctx, apply, 2, 0, '=SUM(A1:A2)*2');
        expect(sheet().value(2, 0)).toBe(10);
        expect(sheet().formula(2, 0)).toBe('=SUM(A1:A2)*2');
        expect(batches).toHaveLength(1);
        expect(batches[0]).toHaveLength(1);
    });

    test('a formula that names a sheet reads that sheet', () => {
        const { ctx, apply, sheet } = grid({ id: 'S' }, { id: 'T', name: 'Totals', cells: { B2: 7 } });
        typeCell(ctx, apply, 0, 0, '=Totals!B2+1');
        expect(sheet().value(0, 0)).toBe(8);
    });

    test('a formula that would store past the bound is refused with a notice, and nothing is applied', () => {
        const { ctx, apply, batches } = grid({ id: 'S' });
        typeCell(ctx, apply, 0, 0, `=${'1+'.repeat(20_000)}1`);
        expect(ctx.warning).toBe('This formula is too long.');
        expect(batches).toEqual([]);
    });

    test('a lone = is a text, not a formula', () => {
        const { ctx, apply, sheet } = grid({ id: 'S' });
        typeCell(ctx, apply, 0, 0, '=');
        expect(sheet().content(0, 0)).toEqual({ v: '=' });
        expect(ctx.warning).toBeUndefined();
    });

    test('typing what the cell holds applies nothing: a value, a formula, and nothing into an empty cell', () => {
        const { ctx, apply, batches } = grid({ id: 'S', cells: { A1: 5, A2: '=A1+1', A3: 'x' } });
        typeCell(ctx, apply, 0, 0, '5');
        typeCell(ctx, apply, 1, 0, '=A1+1');
        typeCell(ctx, apply, 2, 0, 'x');
        typeCell(ctx, apply, 3, 0, '');
        expect(batches).toEqual([]);
    });

    test('a cell typed over keeps its link, a formula too, and an emptied cell loses it', () => {
        const link = { type: 'webpage', address: 'https://eigen.is' } as const;
        const { ctx, apply, sheet, batches } = grid({
            id: 'S',
            cells: { A1: { v: 'go', link }, A2: { v: 'go', link } },
        });
        typeCell(ctx, apply, 0, 0, 'go');
        expect(batches).toEqual([]);
        typeCell(ctx, apply, 0, 0, 'there');
        expect(sheet().content(0, 0)).toEqual({ v: 'there', link });
        typeCell(ctx, apply, 0, 0, '=1+1');
        expect(sheet().links([0, 0, 0, 0])).toEqual([{ row: 0, column: 0, link }]);
        typeCell(ctx, apply, 1, 0, '');
        expect(sheet().content(1, 0)).toBeNull();
    });

    test('typing nothing into a cell that holds something empties it', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: 5 } });
        typeCell(ctx, apply, 0, 0, '');
        expect(sheet().content(0, 0)).toBeNull();
    });

    // Excel's Stop alert: input that breaks a rule set to refuse it is not written, and the notice says why.
    test("a rule that prohibits invalid input refuses it, with the rule's notice", () => {
        const rule = (type: string, type2: string, value1: string, value2 = '') => ({
            ranges: [[0, 0, 9, 0] as const],
            order: 'a0',
            rule: { type, type2, value1, value2, prohibitInput: true },
        });
        const { ctx, apply, sheet, batches } = grid({
            id: 'S',
            cells: { A3: 7 },
            records: { validation: { n: rule('number', 'between', '1', '10') } },
        });
        expect(typeCell(ctx, apply, 0, 0, '50')).toBe(false);
        expect(ctx.warning).toBe('Input must be a number between 1 and 10.');
        expect(typeCell(ctx, apply, 1, 0, 'ten')).toBe(false);
        expect(batches).toEqual([]);
        ctx.warning = undefined;
        expect(typeCell(ctx, apply, 0, 0, '5')).toBe(true);
        expect(typeCell(ctx, apply, 2, 0, '')).toBe(true);
        expect(ctx.warning).toBeUndefined();
        expect([sheet().value(0, 0), sheet().value(2, 0)]).toEqual([5, null]);
        // A formula's value is known only once it computes; a rich text is checked as its text.
        expect(typeCell(ctx, apply, 3, 0, '=50')).toBe(true);
        expect(typeCell(ctx, apply, 4, 0, [{ v: '5', bl: 1 }])).toBe(true);
        expect(typeCell(ctx, apply, 5, 0, [{ v: '50', bl: 1 }])).toBe(false);

        const list = grid({ id: 'S', records: { validation: { l: rule('dropdown', '', 'Red,Green') } } });
        expect(typeCell(list.ctx, list.apply, 0, 0, 'Purple')).toBe(false);
        expect(list.ctx.warning).toBe('Input must be an item on the specified list.');
        expect(typeCell(list.ctx, list.apply, 0, 0, 'Green')).toBe(true);
        expect(typeCell(list.ctx, list.apply, 1, 0, "'Red")).toBe(true);
    });

    test('a rule that only warns lets invalid input in', () => {
        const { ctx, apply, sheet } = grid({
            id: 'S',
            records: {
                validation: {
                    n: {
                        ranges: [[0, 0, 0, 0]],
                        order: 'a0',
                        rule: { type: 'number', type2: 'between', value1: '1', value2: '10' },
                    },
                },
            },
        });
        expect(typeCell(ctx, apply, 0, 0, '50')).toBe(true);
        expect(sheet().value(0, 0)).toBe(50);
    });

    test('a read-only grid types nothing', () => {
        const { ctx, apply, batches } = grid({ id: 'S' });
        ctx.allowEdit = false;
        typeCell(ctx, apply, 0, 0, '5');
        expect(batches).toEqual([]);
    });

    describe('the row fit', () => {
        const wrapped: SheetSpec = { id: 'S', looks: [['A1:A3', { tb: '2' }]], columns: [[[0, 0], { size: 73 }]] };
        const long = 'one two three four five six seven eight nine ten';

        test('typed text that wraps grows its row, formats first, in the one batch', () => {
            const { ctx, apply, sheet, batches } = grid(wrapped);
            measuring(ctx);
            typeCell(ctx, apply, 0, 0, long);
            expect(batches).toHaveLength(1);
            expect(batches[0].map((op) => op.kind)).toEqual(['format', 'input']);
            const size = sheet().row(0).size ?? 0;
            expect(size).toBeGreaterThan(40);
            expect(sheet().row(0).custom).toBeUndefined();
        });

        test('a short text, a number, a row sized by hand and a merged cell grow no row', () => {
            const { ctx, apply, batches } = grid({
                ...wrapped,
                rows: [[[1, 1], { size: 20, custom: 1 }]],
                merges: ['A3:B3'],
            });
            measuring(ctx);
            typeCell(ctx, apply, 0, 0, 'one');
            typeCell(ctx, apply, 0, 0, '12345678');
            typeCell(ctx, apply, 1, 0, long);
            typeCell(ctx, apply, 2, 0, long);
            expect(batches.map((ops) => ops.map((op) => op.kind))).toEqual([
                ['input'],
                ['input'],
                ['input'],
                ['input'],
            ]);
        });

        // As Excel, Google Sheets and the old grid grow a row for a larger font.
        test('a font too large for its row grows it, wrapped or not, a number too, and a tall character none', () => {
            const { ctx, apply, sheet, batches } = grid({ id: 'S', looks: [['A1:A3', { fs: 36 }]] });
            measuring(ctx, 'É(');
            typeCell(ctx, apply, 0, 0, 'abc');
            typeCell(ctx, apply, 1, 0, '12');
            // Taller than a row at the default size, but a line is as tall as its font.
            typeCell(ctx, apply, 3, 0, 'École (x)');
            expect(batches.map((ops) => ops.map((op) => op.kind))).toEqual([
                ['format', 'input'],
                ['format', 'input'],
                ['input'],
            ]);
            expect([sheet().row(0).size, sheet().row(1).size, sheet().row(3).size]).toEqual([47, 47, undefined]);
            expect(sheet().row(0).custom).toBeUndefined();
        });

        // As Excel fits a row no one sized by hand.
        test('a row fitted before shrinks to its tallest cell, the default at least, and one sized by hand or hidden stays', () => {
            const { ctx, apply, sheet } = grid({
                id: 'S',
                cells: { B1: 'big' },
                looks: [
                    ['B1', { fs: 36 }],
                    ['A4', { fs: 36 }],
                ],
                rows: [
                    [[0, 1], { size: 80 }],
                    [[2, 2], { size: 80, custom: 1 }],
                    [[3, 3], { hidden: 1 }],
                ],
            });
            measuring(ctx);
            typeCell(ctx, apply, 0, 0, 'a');
            typeCell(ctx, apply, 1, 0, 'a');
            typeCell(ctx, apply, 2, 0, 'a');
            typeCell(ctx, apply, 3, 0, 'a');
            expect([0, 1, 2, 3].map((row) => sheet().row(row).size)).toEqual([47, undefined, 80, undefined]);
        });

        test('a typed formula fits no row before it computes', () => {
            const { ctx, apply, batches } = grid({ id: 'S', looks: [['A1', { fs: 36 }]] });
            measuring(ctx);
            typeCell(ctx, apply, 0, 0, '=1+2');
            expect(batches.map((ops) => ops.map((op) => op.kind))).toEqual([['input']]);
        });

        test('the canvas gets its state back', () => {
            const { ctx, apply } = grid(wrapped);
            measuring(ctx);
            const calls: string[] = [];
            const context = ctx.getRefs().canvas.current?.getContext('2d');
            Object.assign(context ?? {}, { save: () => calls.push('save'), restore: () => calls.push('restore') });
            typeCell(ctx, apply, 0, 0, long);
            expect(calls).toEqual(['save', 'restore']);
        });
    });
});

describe('commitEdit', () => {
    // The open editor on a cell, showing `html`.
    function editing(ctx: Context, row: number, column: number, html: string) {
        const input = document.createElement('div');
        input.innerHTML = html;
        Object.assign(ctx.getRefs().cellInput, { current: input });
        ctx.editingCellPosition = [row, column];
    }

    test("types the open editor's text into the cell it was opened on, and closes the edit", () => {
        const { ctx, apply, sheet } = grid({ id: 'S' });
        editing(ctx, 2, 1, '42<br>');
        commitEdit(ctx, apply);
        expect(ctx.editingCellPosition).toEqual([]);
        expect(sheet().value(2, 1)).toBe(42);
    });

    test('a batch the door refuses keeps the edit open with its text', () => {
        const { ctx } = grid({ id: 'S' });
        editing(ctx, 2, 1, '42');
        expect(commitEdit(ctx, () => false)).toBe(false);
        expect(ctx.editingCellPosition).toEqual([2, 1]);
        expect(ctx.getRefs().cellInput.current?.innerText).toBe('42');
    });

    test('text in a style of its own is stored as runs, and text all in the look of the cell is plain', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', looks: [['A2', { bl: 1 }]] });
        editing(ctx, 0, 0, '<span style="font-weight: bold">rich</span> text');
        commitEdit(ctx, apply);
        expect(sheet().content(0, 0)).toEqual({ s: [{ v: 'rich', bl: 1 }, { v: ' text' }] });
        editing(ctx, 1, 0, '<b>all bold</b>');
        commitEdit(ctx, apply);
        expect(sheet().content(1, 0)).toEqual({ v: 'all bold' });
        editing(ctx, 2, 0, '<b>bold</b>');
        commitEdit(ctx, apply);
        expect(sheet().content(2, 0)).toEqual({ s: [{ v: 'bold', bl: 1 }] });
    });

    test('an edit of a rich cell keeps the runs the editor holds, and closed as it opened applies nothing', () => {
        const runs = [{ v: 'rich', bl: 1 as const }, { v: ' text' }];
        const { ctx, apply, sheet, batches } = grid({ id: 'S', cells: { A1: { s: runs } } });
        const opened = runsHtml(runs, runStyleOf(sheet().look(0, 0)));
        editing(ctx, 0, 0, opened);
        commitEdit(ctx, apply);
        expect(batches).toEqual([]);
        editing(ctx, 0, 0, `${opened} more`);
        commitEdit(ctx, apply);
        expect(sheet().content(0, 0)).toEqual({ s: [{ v: 'rich', bl: 1 }, { v: ' text more' }] });
        editing(ctx, 0, 0, '<b>=1+1</b>');
        commitEdit(ctx, apply);
        expect(sheet().value(0, 0)).toBe(2);
    });
});

describe('insertLines and deleteLines', () => {
    const column = { id: 'S', cells: { A1: 1, A2: 2, A3: 3, B1: 'b' }, looks: [['A2', { bl: 1 }]] } as const;

    test('a row before the selection pushes it down, one after it leaves it, each as one lines op', () => {
        const { ctx, apply, sheet, batches } = grid(column);
        ctx.selections = [{ row: [1, 1], column: [0, 0] }];
        insertLines(ctx, apply, true, true);
        expect([0, 1, 2, 3].map((row) => sheet().value(row, 0))).toEqual([1, null, 2, 3]);
        ctx.selections = [{ row: [0, 0], column: [0, 0] }];
        insertLines(ctx, apply, true, false);
        expect([0, 1, 2, 3, 4].map((row) => sheet().value(row, 0))).toEqual([1, null, null, 2, 3]);
        ctx.selections = [{ row: [3, 4], column: [0, 0] }];
        insertLines(ctx, apply, true, false);
        expect([3, 4, 5].map((row) => sheet().value(row, 0))).toEqual([2, 3, null]);
        expect(batches.map((ops) => ops.map((op) => op.kind))).toEqual([['lines'], ['lines'], ['lines']]);
    });

    test('the new line looks like the one before it, and the first line like the one after', () => {
        const { ctx, apply, batches } = grid(column);
        ctx.selections = [{ row: [1, 1], column: [0, 0] }];
        insertLines(ctx, apply, true, true);
        ctx.selections = [{ row: [0, 0], column: [0, 0] }];
        insertLines(ctx, apply, true, true);
        expect(batches.flat().map((op) => (op.kind === 'lines' ? [op.spans, op.like] : null))).toEqual([
            [[[1, 1]], 'before'],
            [[[0, 0]], 'after'],
        ]);
    });

    test('a column before the selection, and one after it', () => {
        const { ctx, apply, sheet } = grid(column);
        ctx.selections = [{ row: [0, 0], column: [1, 1] }];
        insertLines(ctx, apply, false, true);
        expect([0, 1, 2].map((at) => sheet().value(0, at))).toEqual([1, null, 'b']);
        ctx.selections = [{ row: [0, 0], column: [0, 0] }];
        insertLines(ctx, apply, false, false);
        expect([0, 1, 2, 3].map((at) => sheet().value(0, at))).toEqual([1, null, null, 'b']);
    });

    test("deletes the selection's rows, or its columns, whole", () => {
        const { ctx, apply, sheet } = grid(column);
        ctx.selections = [{ row: [0, 1], column: [0, 0] }];
        deleteLines(ctx, apply, true);
        expect(sheet().value(0, 0)).toBe(3);
        ctx.selections = [{ row: [0, 0], column: [0, 0] }];
        deleteLines(ctx, apply, false);
        expect(sheet().value(0, 0)).toBeNull();
    });

    test('no selection, no line', () => {
        const { ctx, apply, batches } = grid(column);
        ctx.selections = undefined;
        insertLines(ctx, apply, true, true);
        deleteLines(ctx, apply, true);
        expect(batches).toEqual([]);
    });
});

describe('fill', () => {
    const source: SheetSpec = {
        id: 'S',
        cells: { A1: 1, B1: '=A1*2', C1: 'x', A2: 'old', B5: 'far' },
        looks: [
            ['A1', { bl: 1 }],
            ['A2:A3', { it: 1, bg: '#ff0000' }],
        ],
    };

    test('carries the rules of its source: a landing joins them, and leaves the rules its source is not under', () => {
        const rule = { type: 'dropdown', type2: '', value1: 'a,b', value2: '' } as const;
        const { ctx, apply, sheet } = grid({
            id: 'S',
            records: {
                validation: {
                    v: { ranges: [[0, 0, 0, 0]], order: 'a0', rule },
                    w: { ranges: [[2, 0, 2, 0]], order: 'a1', rule },
                },
            },
        });
        fill(ctx, apply, [0, 0, 1, 0], [0, 0, 5, 0]);
        // A1 and A2 hold nothing, so only their rules tell them apart: the tiling keeps them apart too.
        expect(sheet().records('validation').get('v')?.ranges).toEqual([
            [0, 0, 0, 0],
            [2, 0, 2, 0],
            [4, 0, 4, 0],
        ]);
        expect(sheet().records('validation').has('w')).toBe(false);
    });

    test('takes the landed cells out of a rule its source is not under, met only where it lands', () => {
        const rule = { type: 'dropdown', type2: '', value1: 'a,b', value2: '' } as const;
        const down = grid({
            id: 'S',
            cells: { A1: 1 },
            records: { validation: { v: { ranges: [[5, 0, 5, 0]], order: 'a0', rule } } },
        });
        fill(down.ctx, down.apply, [0, 0, 0, 0], [0, 0, 9, 0]);
        expect(down.sheet().records('validation').has('v')).toBe(false);
        const right = grid({
            id: 'S',
            cells: { A1: 1 },
            records: { validation: { v: { ranges: [[0, 3, 4, 3]], order: 'a0', rule } } },
        });
        fill(right.ctx, right.apply, [0, 0, 0, 0], [0, 0, 0, 3]);
        expect(right.sheet().records('validation').get('v')?.ranges).toEqual([[1, 3, 4, 3]]);
    });

    test('down: each cell of the row lands on the rows under it, formulas reading the cells beside them', () => {
        const { ctx, apply, sheet } = grid(source);
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 2, 2]);
        expect([1, 2].map((row) => [sheet().value(row, 0), sheet().value(row, 1), sheet().value(row, 2)])).toEqual([
            [1, 2, 'x'],
            [1, 2, 'x'],
        ]);
        expect(sheet().formula(2, 1)).toBe('=A3*2');
        expect(sheet().value(4, 1)).toBe('far');
    });

    test('a landing wears the look of its source whole: its keys set, the rest cleared', () => {
        const { ctx, apply, sheet } = grid(source);
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 2, 2]);
        expect(sheet().look(1, 0)).toEqual({ bl: 1 });
        expect(sheet().look(2, 0)).toEqual({ bl: 1 });
        expect(sheet().look(1, 1)).toEqual({});
    });

    test('the batch lists its formats first, one for each look, and one input of a run a column', () => {
        const { ctx, apply, batches } = grid(source);
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 2, 2]);
        expect(batches).toHaveLength(1);
        expect(batches[0].map((op) => op.kind)).toEqual(['format', 'format', 'input']);
        const input = batches[0][2];
        expect(input.kind === 'input' && input.runs?.map(([rect]) => rect)).toEqual([
            [1, 0, 2, 0],
            [1, 1, 2, 1],
            [1, 2, 2, 2],
        ]);
        expect(input.kind === 'input' && input.texts).toHaveLength(1);
    });

    test('right: each cell of the column lands on the columns beside it', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: 1, A2: '=A1+1' } });
        fill(ctx, apply, [0, 0, 1, 0], [0, 0, 1, 2]);
        expect([1, 2].map((at) => [sheet().value(0, at), sheet().value(1, at)])).toEqual([
            [1, 2],
            [1, 2],
        ]);
        expect(sheet().formula(1, 2)).toBe('=C1+1');
    });

    test('up and left land on the cells before the source', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { C3: 9 } });
        fill(ctx, apply, [2, 2, 2, 2], [0, 2, 2, 2]);
        expect([0, 1].map((row) => sheet().value(row, 2))).toEqual([9, 9]);
        fill(ctx, apply, [2, 2, 2, 2], [2, 0, 2, 2]);
        expect([0, 1].map((at) => sheet().value(2, at))).toEqual([9, 9]);
    });

    test('a source of more lines repeats tile by tile, also upward', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A3: 'a', A4: 'b' } });
        fill(ctx, apply, [2, 0, 3, 0], [2, 0, 6, 0]);
        expect([4, 5, 6].map((row) => sheet().value(row, 0))).toEqual(['a', 'b', 'a']);
        fill(ctx, apply, [2, 0, 3, 0], [0, 0, 3, 0]);
        expect([0, 1].map((row) => sheet().value(row, 0))).toEqual(['a', 'b']);
    });

    test('every tile wears the looks of the source cells it repeats', () => {
        const { ctx, apply, sheet } = grid({
            id: 'S',
            looks: [
                ['A1', { bl: 1 }],
                ['A2', { it: 1 }],
            ],
        });
        fill(ctx, apply, [0, 0, 1, 0], [0, 0, 5, 0]);
        expect([2, 3, 4, 5].map((row) => sheet().look(row, 0))).toEqual([{ bl: 1 }, { it: 1 }, { bl: 1 }, { it: 1 }]);
    });

    test('a tile before the source counts back from its corner', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A4: 'a', A5: 'b', A6: 'c', D2: 1, E2: 2, F2: 3 } });
        fill(ctx, apply, [3, 0, 5, 0], [1, 0, 5, 0]);
        expect([1, 2].map((row) => sheet().value(row, 0))).toEqual(['b', 'c']);
        fill(ctx, apply, [1, 3, 2, 5], [1, 1, 2, 5]);
        expect([1, 2].map((at) => sheet().value(1, at))).toEqual([2, 3]);
    });

    test('an empty source cell empties its landings', () => {
        const { ctx, apply, sheet } = grid(source);
        fill(ctx, apply, [3, 0, 3, 0], [1, 0, 3, 0]);
        expect(sheet().content(1, 0)).toBeNull();
    });

    test('a target that is the source fills nothing, and a fill leaves the selection as it was', () => {
        const { ctx, apply, batches } = grid(source);
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 0, 2]);
        expect(batches).toEqual([]);
        ctx.selections = [{ row: [1, 1], column: [1, 1], row_focus: 1, column_focus: 1 }];
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 2, 2]);
        expect(ctx.selections).toEqual([{ row: [1, 1], column: [1, 1], row_focus: 1, column_focus: 1 }]);
    });

    // As in Excel and Google Sheets: a row the filter leaves out keeps what it holds, and a line hidden by hand does not.
    test('lands on every line but the rows the filter leaves out: a row and a column hidden by hand take theirs', () => {
        const spec = (cells: SheetSpec['cells']): SheetSpec => ({
            id: 'S',
            cells,
            rows: [[[2, 2], { hidden: 1 }]],
            columns: [[[1, 1], { hidden: 1 }]],
            records: {
                filter: { f: { rect: [0, 0, 9, 3] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[4, 4]] } },
            },
        });
        const column = (sheet: ReturnType<typeof grid>['sheet'], at: number) =>
            [0, 1, 2, 3, 4, 5].map((row) => sheet().value(row, at));

        const down = grid(spec({ A1: 'a', B1: 'b', C1: 'c', A3: 'hid', A5: 'out' }));
        fill(down.ctx, down.apply, [0, 0, 0, 2], [0, 0, 5, 2]);
        expect(column(down.sheet, 0)).toEqual(['a', 'a', 'a', 'a', 'out', 'a']);
        expect(column(down.sheet, 1)).toEqual(['b', 'b', 'b', 'b', null, 'b']);
        expect(column(down.sheet, 2)).toEqual(['c', 'c', 'c', 'c', null, 'c']);

        const right = grid(spec({ A2: 'r', B2: 'hid', A3: 'h', A5: 'f', C5: 'out' }));
        fill(right.ctx, right.apply, [1, 0, 4, 0], [1, 0, 4, 3]);
        expect([0, 1, 2, 3].map((at) => right.sheet().value(1, at))).toEqual(['r', 'r', 'r', 'r']);
        expect([0, 1, 2, 3].map((at) => right.sheet().value(2, at))).toEqual(['h', 'h', 'h', 'h']);
        expect([0, 1, 2, 3].map((at) => right.sheet().value(4, at))).toEqual(['f', null, 'out', null]);

        const tiles = grid(spec({ A1: 1, A2: 2, B1: 'x' }));
        fill(tiles.ctx, tiles.apply, [0, 0, 1, 1], [0, 0, 5, 1]);
        expect(column(tiles.sheet, 0)).toEqual([1, 2, 1, 2, null, 2]);
        expect(column(tiles.sheet, 1)).toEqual(['x', null, 'x', null, null, null]);
    });

    // As in Excel, a merge's corner takes its landing and the cells it covers take none.
    test('lands nothing in the cells a merge covers past its corner', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: 'a', B1: 'b' }, merges: ['A3:B4'] });
        fill(ctx, apply, [0, 0, 0, 1], [0, 0, 4, 1]);
        expect([1, 2, 3, 4].map((row) => [sheet().content(row, 0), sheet().content(row, 1)])).toEqual([
            [{ v: 'a' }, { v: 'b' }],
            [{ v: 'a' }, null],
            [null, null],
            [{ v: 'a' }, { v: 'b' }],
        ]);
        const across = grid({ id: 'S', cells: { A1: 'a' }, merges: ['C1:D2'] });
        fill(across.ctx, across.apply, [0, 0, 1, 0], [0, 0, 1, 4]);
        expect([1, 2, 3, 4].map((at) => across.sheet().content(0, at))).toEqual([
            { v: 'a' },
            { v: 'a' },
            null,
            { v: 'a' },
        ]);
        expect(across.sheet().content(1, 2)).toBeNull();
    });

    test('a source of more lines lands as runs where its cells repeat, and cell by cell where they differ', () => {
        const formulas = grid({ id: 'S', cells: { B1: 1, B2: 2, A1: '=B1*2', A2: '=B2*2' } });
        fill(formulas.ctx, formulas.apply, [0, 0, 1, 0], [0, 0, 9, 0]);
        const [input] = formulas.batches[0].filter((op) => op.kind === 'input');
        expect(input.kind === 'input' && [input.runs?.map(([rect]) => rect), input.cells]).toEqual([
            [[2, 0, 9, 0]],
            undefined,
        ]);
        expect(formulas.sheet().formula(9, 0)).toBe('=B10*2');
        const mixed = grid({ id: 'S', cells: { A1: 'x', A2: 'x', A3: 'y' } });
        fill(mixed.ctx, mixed.apply, [0, 0, 2, 0], [0, 0, 8, 0]);
        const [landed] = mixed.batches[0].filter((op) => op.kind === 'input');
        expect(
            landed.kind === 'input' && [landed.runs?.map(([rect]) => rect), landed.cells?.map(([row]) => row)],
        ).toEqual([
            [
                [3, 0, 4, 0],
                [6, 0, 7, 0],
            ],
            [5, 8],
        ]);
        const values = grid({ id: 'S', cells: { A1: 1, A2: 2 } });
        fill(values.ctx, values.apply, [0, 0, 1, 0], [0, 0, 5, 0]);
        expect([2, 3, 4, 5].map((row) => values.sheet().value(row, 0))).toEqual([1, 2, 1, 2]);
        // A repeat that wraps from the source's last cell to its first: y, y ends where the next x lands.
        const wrapping = grid({ id: 'S', cells: { A1: 'x', A2: 'y', A3: 'y' } });
        fill(wrapping.ctx, wrapping.apply, [0, 0, 2, 0], [0, 0, 9, 0]);
        expect([3, 4, 5, 6, 7, 8, 9].map((row) => wrapping.sheet().value(row, 0)).join('')).toBe('xyyxyyx');
    });

    test('a read-only grid fills nothing', () => {
        const { ctx, apply, batches } = grid(source);
        ctx.allowEdit = false;
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 2, 2]);
        expect(batches).toEqual([]);
    });
});

describe('the fill handle', () => {
    const row: SheetSpec = { id: 'S', cells: { A1: 1, B1: 'x', D4: 'far' } };

    // The preview and the drop pick the same axis, rows on a tie, so a drop fills what the preview showed.
    test('a drag as far below the selection as beside it previews and fills down', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { C3: 5 } });
        ctx.visibledatarow = Array.from({ length: 10 }, (_, i) => (i + 1) * 20);
        ctx.visibledatacolumn = Array.from({ length: 10 }, (_, i) => (i + 1) * 100);
        ctx.selections = [
            {
                row: [2, 2],
                column: [2, 2],
                row_focus: 2,
                column_focus: 2,
                top_move: 40,
                left_move: 200,
                height_move: 19,
                width_move: 99,
            },
        ];
        const { container, scrollEl } = gridElements();
        const preview = document.createElement('div');
        preview.className = 'sheet-cell-selected-extend';
        container.append(preview);
        const at = new MouseEvent('mousemove', {
            clientX: SHEET_ROW_HEADER_WIDTH + 4 * 100 + 50,
            clientY: SHEET_COLUMN_HEADER_HEIGHT + 4 * 20 + 10,
        });
        onDropCellSelect(ctx, at, scrollEl, container);
        expect([preview.style.top, preview.style.height, preview.style.left, preview.style.width]).toEqual([
            '40px',
            '59px',
            '200px',
            '99px',
        ]);
        onDropCellSelectEnd(ctx, apply, at, scrollEl, container);
        expect([sheet().value(3, 2), sheet().value(4, 2), sheet().value(2, 3)]).toEqual([5, 5, null]);
    });

    test('a drag beside a tall selection, within its rows, previews and fills across', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: 1 } });
        ctx.visibledatarow = Array.from({ length: 12 }, (_, i) => (i + 1) * 20);
        ctx.visibledatacolumn = Array.from({ length: 5 }, (_, i) => (i + 1) * 100);
        ctx.selections = [
            {
                row: [0, 9],
                column: [0, 0],
                row_focus: 0,
                column_focus: 0,
                top_move: 0,
                left_move: 0,
                height_move: 199,
                width_move: 99,
            },
        ];
        const { container, scrollEl } = gridElements();
        const preview = document.createElement('div');
        preview.className = 'sheet-cell-selected-extend';
        container.append(preview);
        const at = new MouseEvent('mousemove', {
            clientX: SHEET_ROW_HEADER_WIDTH + 2 * 100 + 50,
            clientY: SHEET_COLUMN_HEADER_HEIGHT + 4 * 20 + 10,
        });
        const inside = new MouseEvent('mousemove', {
            clientX: SHEET_ROW_HEADER_WIDTH + 50,
            clientY: SHEET_COLUMN_HEADER_HEIGHT + 4 * 20 + 10,
        });
        onDropCellSelect(ctx, inside, scrollEl, container);
        expect([preview.style.height, preview.style.width]).toEqual(['199px', '99px']);
        onDropCellSelect(ctx, at, scrollEl, container);
        expect([preview.style.height, preview.style.width]).toEqual(['199px', '299px']);
        onDropCellSelectEnd(ctx, apply, at, scrollEl, container);
        expect([sheet().value(0, 2), sheet().value(9, 2)]).toEqual([1, null]);
    });

    test('a drop under the selection fills its columns down to the dropped row', () => {
        const { ctx, apply, sheet } = grid(row);
        dragFill(ctx, apply, { row: [0, 0], column: [0, 1] }, { row: [1, 2], column: [0, 1] }, 'down');
        expect([1, 2].map((at) => [sheet().value(at, 0), sheet().value(at, 1)])).toEqual([
            [1, 'x'],
            [1, 'x'],
        ]);
        expect(ctx.selections).toMatchObject([{ row: [0, 2], column: [0, 1], row_focus: 0, column_focus: 0 }]);
        expect(ctx.cellSelectExtending).toBe(false);
    });

    test('a drop selects what it filled and keeps the active cell where it was', () => {
        const { ctx, apply } = grid({ id: 'S', cells: { C3: 5, C4: 6 } });
        dragFill(ctx, apply, { row: [2, 3], column: [2, 2] }, { row: [0, 1], column: [2, 2] }, 'up');
        expect(ctx.selections).toMatchObject([{ row: [0, 3], column: [2, 2], row_focus: 2, column_focus: 2 }]);
    });

    test('a drop beside the selection fills its rows across, and one before it fills back', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { C3: 5 } });
        dragFill(ctx, apply, { row: [2, 2], column: [2, 2] }, { row: [2, 2], column: [3, 4] }, 'right');
        expect([3, 4].map((at) => sheet().value(2, at))).toEqual([5, 5]);
        dragFill(ctx, apply, { row: [2, 2], column: [2, 2] }, { row: [0, 1], column: [2, 2] }, 'up');
        expect([0, 1].map((at) => sheet().value(at, 2))).toEqual([5, 5]);
        dragFill(ctx, apply, { row: [2, 2], column: [2, 2] }, { row: [2, 2], column: [0, 1] }, 'left');
        expect([0, 1].map((at) => sheet().value(2, at))).toEqual([5, 5]);
    });

    test('a drop on the selection fills nothing', () => {
        const { ctx, apply, batches } = grid(row);
        dragFill(ctx, apply, { row: [0, 0], column: [0, 1] }, { row: [0, 0], column: [0, 1] }, 'down');
        expect(batches).toEqual([]);
    });
});
