// The three writers in the editor's terms: what a person typed, a line inserted or deleted, a block filled. Each
// writer's batch is read as the wire reads it and landed on the workbook the context reads, so a test sees what the
// cells then hold, show and wear, and what the batch said.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { parseA1Range } from '@workspace/formula/text';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { fittedRowHeight, SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import type { CellContent, Op, Rect } from '@workspace/lib/sheets/ops';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Workbook } from '../../../engine/book/workbook';
import type { Context } from '../../../state/context';
import { closeCellEditor, openCellEditor } from '../../../state/modules/cell-editor';
import { onFill, onFillEnd } from '../../../state/modules/fill-handle';
import { clearMeasureTextCache } from '../../../state/modules/fonts';
import { runStyleOf, runsHtml } from '../../../state/modules/inline-string';
import { fill } from '../../../state/writers/blocks';
import { deleteLines, insertLines } from '../../../state/writers/lines';
import { commitEdit, typeCell } from '../../../state/writers/typing';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { bytes } from '../../engine/book/bytes';
import { bookContext } from '../factories/book-context';
import { dragFill, gridElements } from '../factories/grid-dom';
import { listRule, tickBox } from '../factories/validations';

installHappyDom();

afterEach(() => setSystemTime());

// A grid that may edit over a workbook, and the door of a test: each batch applied is kept, read as the wire reads
// it and landed on the workbook, computed.
function grid(...specs: SheetSpec[]) {
    const book: Workbook = workbookOf(...specs);
    const ctx: Context = bookContext(book, { allowEdit: true });
    const batches: Op[][] = [];
    const inverses: Op[][] = [];
    const apply = (ops: Op[]) => {
        const batch = readEntry(JSON.stringify({ g: book.g, now: 45_000, seed: 1, ops }));
        if (!batch) throw new Error(`no batch on the wire: ${JSON.stringify(ops)}`);
        batches.push(ops);
        inverses.push(applyOps(book, batch.ops));
        book.engine.recalc();
        return true;
    };
    const undo = () => applyOps(book, inverses.pop() ?? []);
    return { ctx, apply, undo, batches, sheet: () => reader(book).sheets()[0] };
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
        ['TRUE', true, 'TRUE', undefined],
        ['north', 'north', 'north', undefined],
        ['12%', 0.12, '12%', '0%'],
        ['€5', 5, '€5.00', '€#,##0.00'],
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

    test('a typed date without a year is of this year, and a date rule takes a written date', () => {
        const { ctx, apply, sheet } = grid({
            id: 'S',
            records: {
                validation: {
                    d: {
                        ranges: [[0, 0, 0, 0]],
                        order: 'a0',
                        rule: { type: 'date', condition: 'greaterThan', values: [45000], reject: 1 },
                    },
                },
            },
        });
        setSystemTime(new Date(2027, 5, 1));
        expect(typeCell(ctx, apply, 0, 0, '15 Jun 2024')).toBe(true);
        typeCell(ctx, apply, 1, 0, '15 June');
        expect([0, 1].map((row) => [sheet().value(row, 0), sheet().display(row, 0)])).toEqual([
            [45458, '15 Jun 2024'],
            [46553, '15 June'],
        ]);
    });

    test('a typed error is an error, and a text behind a quote is that text, marked', () => {
        const { ctx, apply, sheet } = grid({ id: 'S' });
        typeCell(ctx, apply, 0, 0, '#N/A');
        expect(sheet().content(0, 0)).toEqual({ v: '#N/A', e: 1 });
        typeCell(ctx, apply, 1, 0, "'007");
        expect(sheet().content(1, 0)).toEqual({ v: '007', qp: 1 });
    });

    test('a number keeps the format of a cell that shows its kind, takes its own over another, and clears a date', () => {
        const { ctx, apply, sheet, batches } = grid({
            id: 'S',
            cells: { A2: 46026, A3: 46026 },
            looks: [
                ['A1', { fa: '0.00' }],
                ['A2:A3', { fa: 'dd/MM/yyyy' }],
            ],
        });
        for (const [row, typed] of ['€5', '€5', '7'].entries()) typeCell(ctx, apply, row, 0, typed);
        expect([0, 1, 2].map((row) => [sheet().display(row, 0), sheet().look(row, 0).fa])).toEqual([
            ['5.00', '0.00'],
            ['€5.00', '€#,##0.00'],
            ['7', undefined],
        ]);
        expect(batches.map((ops) => ops.map((op) => op.kind))).toEqual([
            ['input'],
            ['format', 'input'],
            ['format', 'input'],
        ]);
    });

    test('the number a cell holds, typed in another format, changes the format', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: 0.25, A2: 5 } });
        typeCell(ctx, apply, 0, 0, '25%');
        typeCell(ctx, apply, 1, 0, '€5');
        expect([sheet().display(0, 0), sheet().display(1, 0)]).toEqual(['25%', '€5.00']);
    });

    test('a text typed afresh is read, also where the cell holds or shows that same text', () => {
        const { ctx, apply, sheet } = grid({
            id: 'S',
            cells: { A1: '5', A2: 0.12345, A3: 7 },
            looks: [
                ['A2', { fa: '0%' }],
                ['A3', { fa: '@' }],
            ],
        });
        for (const [row, typed] of ['5', '12%', '7'].entries()) typeCell(ctx, apply, row, 0, typed);
        expect([0, 1, 2].map((row) => sheet().value(row, 0))).toEqual([5, 0.12, '7']);
    });

    test('the number a formula shows, typed over it, takes its place', () => {
        // A2 reads another file, so it holds the value it came with.
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: '=3+4', A2: { f: "='[1]Rates'!R1C1", v: 7 } } });
        expect(sheet().value(1, 0)).toBe(7);
        for (const row of [0, 1]) typeCell(ctx, apply, row, 0, '7');
        expect([sheet().content(0, 0), sheet().content(1, 0)]).toEqual([{ v: 7 }, { v: 7 }]);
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

    test('a formula gives a General cell its number format in the same batch, and one undo takes both back', () => {
        const { ctx, apply, sheet, batches, undo } = grid({
            id: 'S',
            cells: { A1: 46026 },
            looks: [
                ['A1', { fa: 'dd/MM/yyyy' }],
                ['B2', { fa: '0.00' }],
            ],
        });
        for (const column of [1, 0]) typeCell(ctx, apply, 1, column, '=A1+30');
        expect([sheet().display(1, 0), sheet().display(1, 1)]).toEqual(['03/02/2026', '46056.00']);
        expect(batches.map((ops) => ops.map((op) => op.kind))).toEqual([['input'], ['format', 'input']]);
        undo();
        expect([sheet().content(1, 0), sheet().look(1, 0).fa]).toEqual([null, undefined]);
    });

    test('the same formula typed again gives a General cell its format, and changes nothing where it has one', () => {
        const { ctx, apply, sheet, batches } = grid({
            id: 'S',
            cells: { A1: '=TODAY()', A2: '=TODAY()', A3: '=TODAY()' },
            looks: [
                ['A2', { fa: '0.00' }],
                ['A3', { fa: 'dd/MM/yyyy' }],
            ],
        });
        for (const row of [0, 1, 2]) typeCell(ctx, apply, row, 0, '=TODAY()');
        expect(batches).toHaveLength(1);
        expect(sheet().look(0, 0).fa).toBe('dd/MM/yyyy');
    });

    test('a date format the old formula gave leaves with it, one a person chose stays, and so does a currency', () => {
        const { ctx, apply, sheet } = grid({
            id: 'S',
            cells: {
                A1: 46026,
                B1: 5,
                C1: '=TODAY()',
                C2: '=TODAY()',
                C3: '=TODAY()',
                C4: '=TODAY()',
                C5: '=B1*2',
                C6: '=TIME(1,30,0)',
            },
            looks: [
                ['A1', { fa: 'yyyy-MM-dd' }],
                ['B1', { fa: '€#,##0.00' }],
                ['C1:C3', { fa: 'dd/MM/yyyy' }],
                ['C4', { fa: 'd MMM yyyy' }],
                ['C5', { fa: '€#,##0.00' }],
                ['C6', { fa: 'HH:mm:ss' }],
            ],
        });
        const typed = ['=TODAY()-A1', '=B1+1', '7', '=1+1', '=1+1', '=1+1'];
        for (const [row, text] of typed.entries()) typeCell(ctx, apply, row, 2, text);
        expect(typed.map((_, row) => sheet().look(row, 2).fa)).toEqual([
            undefined,
            '€#,##0.00',
            undefined,
            'd MMM yyyy',
            '€#,##0.00',
            undefined,
        ]);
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
        const { ctx, apply, batches } = grid({
            id: 'S',
            cells: { A1: 5, A2: '=A1+1', A3: 'x', A5: '110101199003078888' },
        });
        typeCell(ctx, apply, 0, 0, '5');
        typeCell(ctx, apply, 1, 0, '=A1+1');
        typeCell(ctx, apply, 2, 0, 'x');
        typeCell(ctx, apply, 3, 0, '');
        typeCell(ctx, apply, 4, 0, '110101199003078888');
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
        const rule = (refused: DataValidationRule) => ({
            ranges: [[0, 0, 9, 0] as const],
            order: 'a0',
            rule: { ...refused, reject: 1 as const },
        });
        const { ctx, apply, sheet, batches } = grid({
            id: 'S',
            cells: { A3: 7 },
            records: { validation: { n: rule({ type: 'number', condition: 'between', values: [1, 10] }) } },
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

        const list = grid({ id: 'S', records: { validation: { l: rule(listRule(['Red', 'Green'])) } } });
        expect(typeCell(list.ctx, list.apply, 0, 0, 'Purple')).toBe(false);
        expect(list.ctx.warning).toBe('Input must be an item on the specified list.');
        expect(typeCell(list.ctx, list.apply, 0, 0, 'Green')).toBe(true);
        expect(typeCell(list.ctx, list.apply, 1, 0, "'Red")).toBe(true);
    });

    test('a text a rule names itself stays that text, where the number it reads as shows otherwise', () => {
        const over = (column: number, rule: DataValidationRule) => ({
            ranges: [[0, column, 9, column] as const],
            order: 'a0',
            rule: { ...rule, reject: 1 as const },
        });
        const { ctx, apply, sheet, batches } = grid({
            id: 'S',
            records: {
                validation: {
                    list: over(0, listRule(['€5', '05', '2024/1/5', '7', '25%'])),
                    box: over(1, tickBox('€1', '€0')),
                    text: over(2, { type: 'text', match: 'exactly', text: '(5)' }),
                    length: over(3, { type: 'length', condition: 'equal', values: [5] }),
                },
            },
        });
        for (const [row, typed] of ['€5', '05', '2024/1/5', '7', '25%'].entries()) typeCell(ctx, apply, row, 0, typed);
        expect([0, 1, 2, 3, 4].map((row) => sheet().value(row, 0))).toEqual(['€5', '05', '2024/1/5', 7, 0.25]);
        typeCell(ctx, apply, 0, 1, '€1');
        typeCell(ctx, apply, 0, 2, '(5)');
        expect([sheet().value(0, 1), sheet().value(0, 2)]).toEqual(['€1', '(5)']);
        expect(batches.map((ops) => ops.length)).toEqual([1, 1, 1, 1, 2, 1, 1]);
        // A length is no text a rule names, so the number is checked and refused.
        expect(typeCell(ctx, apply, 0, 3, '1,234')).toBe(false);
    });

    test('an item picked from a list shows as that item, one after the other in one cell', () => {
        const months = { ...listRule(['May 2026', 'June 2026', '8712345678901', 'true']), reject: 1 as const };
        const rates = { ...listRule(['1.5%', '2%']), reject: 1 as const };
        const { ctx, apply, sheet } = grid({
            id: 'S',
            looks: [['B1', { fa: '0%' }]],
            records: {
                validation: {
                    m: { ranges: [[0, 0, 0, 0]], order: 'a0', rule: months },
                    r: { ranges: [[0, 1, 0, 1]], order: 'a1', rule: rates },
                },
            },
        });
        const pick = (column: number, typed: string) => {
            expect(typeCell(ctx, apply, 0, column, typed)).toBe(true);
            expect(sheet().display(0, column)).toBe(typed);
            return sheet().value(0, column);
        };
        expect(['May 2026', 'June 2026', '8712345678901', 'true'].map((typed) => pick(0, typed))).toEqual([
            46143,
            'June 2026',
            '8712345678901',
            'true',
        ]);
        // The cell would show 1.5% as 2%, another item.
        expect(['1.5%', '2%'].map((typed) => pick(1, typed))).toEqual(['1.5%', 0.02]);
    });

    test('a rule that names no text leaves a typed number a number', () => {
        const over = (column: number, rule: DataValidationRule) => ({
            ranges: [[0, column, 0, column] as const],
            order: 'a0',
            rule: { ...rule, reject: 1 as const },
        });
        const { ctx, apply, sheet } = grid({
            id: 'S',
            records: {
                validation: {
                    number: over(0, { type: 'number', condition: 'greaterThan', values: [0] }),
                    without: over(1, { type: 'text', match: 'notContains', text: 'x' }),
                    percent: over(2, tickBox('5%', '0%')),
                },
            },
        });
        for (const [column, typed] of ['007', '€5', '5%'].entries()) typeCell(ctx, apply, 0, column, typed);
        // A tick box compares its cell's value with its own text, which 0.05 is not.
        expect([0, 1, 2].map((column) => sheet().value(0, column))).toEqual([7, 5, '5%']);
    });

    test('a number picked from a list stays a number, whatever format its cell shows it in', () => {
        const rule = { ...listRule(['1', '1000', '5%']), reject: 1 as const };
        const { ctx, apply, sheet } = grid({
            id: 'S',
            looks: [['A1:A3', { fa: '0.00' }]],
            records: { validation: { l: { ranges: [[0, 0, 9, 0]], order: 'a0', rule } } },
        });
        for (const [row, typed] of ['1', '1000', '5%'].entries()) {
            expect(typeCell(ctx, apply, row, 0, typed)).toBe(true);
        }
        expect([0, 1, 2].map((row) => [sheet().value(row, 0), sheet().display(row, 0)])).toEqual([
            [1, '1.00'],
            [1000, '1000.00'],
            [0.05, '5%'],
        ]);
    });

    test('a rule that only warns lets invalid input in', () => {
        const { ctx, apply, sheet } = grid({
            id: 'S',
            records: {
                validation: {
                    n: {
                        ranges: [[0, 0, 0, 0]],
                        order: 'a0',
                        rule: { type: 'number', condition: 'between', values: [1, 10] },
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

        test('a short text, a number, a row sized by hand and a merge over two rows grow no row', () => {
            const { ctx, apply, batches } = grid({
                ...wrapped,
                rows: [[[1, 1], { size: 20, custom: 1 }]],
                merges: ['A3:A4'],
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

        // As Google Sheets fits it, and the import: the text wraps across the merge's columns, not its first.
        test('a merge one row tall grows its row to its text laid across all its columns', () => {
            const { ctx, apply, sheet } = grid({
                ...wrapped,
                looks: [['A1:B2', { tb: '2' }]],
                columns: [[[0, 1], { size: 73 }]],
                merges: ['A1:B1'],
            });
            measuring(ctx);
            typeCell(ctx, apply, 0, 0, long);
            typeCell(ctx, apply, 1, 0, long);
            const [merged, alone] = [sheet().row(0).size ?? 0, sheet().row(1).size ?? 0];
            expect(merged).toBeGreaterThan(ctx.defaultrowlen);
            expect(merged).toBeLessThan(alone);
        });

        test('a cell a merge covers counts for nothing, whatever it holds', () => {
            const { ctx, apply, sheet } = grid({
                ...wrapped,
                cells: { B1: long },
                looks: [['A1:B1', { tb: '2' }]],
                rows: [[[0, 0], { size: 80 }]],
                merges: ['A1:B1'],
            });
            measuring(ctx);
            typeCell(ctx, apply, 0, 2, 'a');
            expect(sheet().row(0).size).toBeUndefined();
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
            expect([sheet().row(0).size, sheet().row(1).size, sheet().row(3).size]).toEqual([56, 56, undefined]);
            expect(sheet().row(0).custom).toBeUndefined();
        });

        test('a rotated number fits its row as the cell shows it', () => {
            const rotated = (fa: string): SheetSpec => ({ id: 'S', looks: [['A1', { rt: 90, fa }]] });
            const [short, long] = ['0', '0.0000000000'].map((fa) => {
                const { ctx, apply, sheet } = grid(rotated(fa));
                measuring(ctx);
                typeCell(ctx, apply, 0, 0, '5');
                return sheet().row(0).size ?? 0;
            });
            expect(long).toBeGreaterThan(short + 50);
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
            expect([0, 1, 2, 3].map((row) => sheet().row(row).size)).toEqual([56, undefined, 80, undefined]);
        });

        test('a typed formula fits no row before it computes', () => {
            const { ctx, apply, batches } = grid({ id: 'S', looks: [['A1', { fs: 36 }]] });
            measuring(ctx);
            typeCell(ctx, apply, 0, 0, '=1+2');
            expect(batches.map((ops) => ops.map((op) => op.kind))).toEqual([['input']]);
        });

        // The shapes the import's own test fits (`row-fit.test.ts` in the API): a row left taller shrinks, at an edit
        // beside it, to the height the import gives it, by the rule both call.
        test('an edit beside a row fits it as the import does: lines, merges and a larger run', () => {
            const tall = 200;
            const { ctx, apply, sheet } = grid({
                id: 'S',
                cells: {
                    B1: 'one',
                    B2: 'one\ntwo',
                    B3: 'one\ntwo\nthree',
                    D5: 'abc abc abc\nx\ny',
                    E5: 'one\ntwo\nthree\nfour',
                    D7: 'one\ntwo\nthree',
                    B10: { s: [{ v: 'small ' }, { v: 'large', fs: 24 }] },
                },
                looks: [['B1:E8', { tb: '2' }]],
                columns: [
                    [[1, 1], { size: 210 }],
                    [[3, 4], { size: 60 }],
                ],
                rows: [[[0, 9], { size: tall }]],
                merges: ['D5:E5', 'D7:D8'],
            });
            measuring(ctx);
            for (const row of [0, 1, 2, 4, 6, 9]) typeCell(ctx, apply, row, 6, 'x');
            expect([0, 1, 2, 4, 6, 9].map((row) => sheet().row(row).size)).toEqual([
                undefined,
                fittedRowHeight(2, 10),
                fittedRowHeight(3, 10),
                fittedRowHeight(3, 10),
                undefined,
                fittedRowHeight(1, 24),
            ]);
        });

        test('the canvas gets its state back', () => {
            const { ctx, apply } = grid(wrapped);
            measuring(ctx);
            clearMeasureTextCache();
            const context = ctx.getRefs().canvas.current?.getContext('2d');
            if (!context) throw new Error('No canvas');
            const saved: { font: string; textBaseline: CanvasTextBaseline }[] = [];
            const measured: string[] = [];
            const { measureText } = context;
            Object.assign(context, {
                font: 'the painter',
                textBaseline: 'middle',
                save: () => saved.push({ font: context.font, textBaseline: context.textBaseline }),
                restore: () => Object.assign(context, saved.pop()),
                measureText: (text: string) => {
                    measured.push(context.font);
                    return measureText.call(context, text);
                },
            });
            typeCell(ctx, apply, 0, 0, long);
            expect(measured).not.toContain('the painter');
            expect(measured.length).toBeGreaterThan(0);
            expect([context.font, context.textBaseline]).toEqual(['the painter', 'middle']);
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

    // Opens the editor on a cell as F2 or a double click does, or as a typed key does, with `html` of its own.
    function open(ctx: Context, row: number, column: number, html?: string): HTMLElement {
        const input = document.createElement('div');
        Object.assign(ctx.getRefs().cellInput, { current: input });
        openCellEditor(ctx, row, column, { html });
        return input;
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

    test('a text that starts with an apostrophe keeps it, plain and rich, and a quote typed before it is none of it', () => {
        const { ctx, apply, sheet, batches } = grid({
            id: 'S',
            cells: {
                A1: "'s-Hertogenbosch",
                A2: { s: [{ v: "'t " }, { v: 'Hart', bl: 1 }] },
                A3: { s: [{ v: "'s-" }, { v: 'Hertogenbosch' }] },
            },
        });
        for (const row of [0, 1, 2]) {
            open(ctx, row, 0);
            commitEdit(ctx, apply);
        }
        expect(batches).toEqual([]);
        open(ctx, 2, 0).append(' 2');
        commitEdit(ctx, apply);
        editing(ctx, 1, 0, "''t <b>Hart</b> 2");
        commitEdit(ctx, apply);
        editing(ctx, 0, 0, "''s-<b>Hertogenbosch</b>");
        commitEdit(ctx, apply);
        expect([0, 1, 2].map((row) => sheet().value(row, 0))).toEqual([
            "'s-Hertogenbosch",
            "'t Hart 2",
            "'s-Hertogenbosch 2",
        ]);
    });

    const link = { type: 'webpage', address: 'https://eigen.is' } as const;
    test.each<[string, NonNullable<SheetSpec['cells']>[string], string?]>([
        ['a number', '007'],
        ['a date', '2024-06-15'],
        ['a boolean', 'TRUE'],
        ['an amount', '€5'],
        ['a formula', { v: '=1+1' }],
        ['a number behind a quote', { v: '007', qp: 1, link }],
        ['a number in the text format', { v: '007', qp: 1 }, '@'],
        ['two lines', 'one\r\ntwo\n'],
        ['a percent that shows less than it holds', 0.12345, '0%'],
        ['a time that shows less than it holds', 0.3756, 'h:mm'],
        ['a long number', 4111111111111111],
        ['a number that shows as a day', 45458.5, 'dd/MM/yyyy'],
        ['a formula it computes', '=1+1'],
        ['rich text', { s: [{ v: '0', bl: 1 }, { v: '07' }] }],
        ['rich text all in one look', { s: [{ v: '007' }] }],
        ['rich text that ends in an empty line', { s: [{ v: 'one', bl: 1 }, { v: '\n' }] }],
        ['rich text that ends in two empty lines', { s: [{ v: 'one\r\n\r\n', bl: 1 }] }],
        ['a text that ends in two empty lines', { v: 'one\n\n' }],
        ['a lone line break', { v: '\n' }],
    ])('a cell opened and left unchanged applies nothing: %s', (_, held, fa = 'General') => {
        const { ctx, apply, batches } = grid({ id: 'S', cells: { A1: held }, looks: [['A1', { fa }]] });
        open(ctx, 0, 0);
        expect(commitEdit(ctx, apply)).toBe(true);
        expect(ctx.editingCellPosition).toEqual([]);
        expect(batches).toEqual([]);
    });

    test('a text changed in the open editor is read as typed, and typed back it is no edit', () => {
        const { ctx, apply, sheet, batches } = grid({ id: 'S', cells: { A1: '007', A2: { v: '=1+1' } } });
        for (const [row, back] of ['007', '=1+1'].entries()) {
            const input = open(ctx, row, 0);
            input.innerText = 'other';
            // A contenteditable shows the end of its text with a break of its own.
            input.innerHTML = `<span>${back}</span><br>`;
            commitEdit(ctx, apply);
        }
        expect(batches).toEqual([]);
        open(ctx, 0, 0).innerText = '0078';
        commitEdit(ctx, apply);
        expect(sheet().value(0, 0)).toBe(78);
    });

    // Each `left` is the markup an engine leaves, read off Chromium, WebKit and Firefox.
    const bold = { v: 'one', bl: 1 } as const;
    test.each<[string, NonNullable<SheetSpec['cells']>[string], string, CellContent | null]>([
        ['a lone break emptied, as Chromium leaves it', { v: '\n' }, '\n', null],
        ['a lone break emptied, as Firefox leaves it', { v: '\n' }, '<br>', null],
        ['the last of two empty lines taken out', { v: 'one\n\n' }, 'one\n<br>', { v: 'one\n' }],
        ['the empty line taken out, as Chromium leaves it', { v: 'one\n' }, 'one<br>', { v: 'one' }],
        ['the empty line taken out, as Firefox leaves it', { v: 'one\n' }, 'one', { v: 'one' }],
        ['a letter typed before the empty line', { v: 'one\n' }, 'once\n<br>', { v: 'once\n' }],
        ['a second empty line typed', { v: 'one\n' }, 'one\n\n<br>', { v: 'one\n\n' }],
        ['text typed on the empty line', { v: 'one\n' }, 'one\nx', { v: 'one\nx' }],
        ['the empty line taken out of rich text', { s: [{ ...bold, v: 'one\r\n' }] }, '<b>one</b><br>', { s: [bold] }],
        ['an empty line typed after rich text', { s: [bold] }, '<b>one\n</b><br>', { s: [{ ...bold, v: 'one\r\n' }] }],
        ['the same after a format rewrote it', { s: [bold] }, '<b>one\n\n</b>', { s: [{ ...bold, v: 'one\r\n' }] }],
    ])("the last line break of an editor is the browser's, never the text's: %s", (_, held, left, stored) => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: held } });
        open(ctx, 0, 0).innerHTML = left;
        commitEdit(ctx, apply);
        expect(sheet().content(0, 0)).toEqual(stored);
    });

    test('a letter typed into a text that ends in an empty line keeps the line it opened with', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: { v: 'one\n' } } });
        const text = open(ctx, 0, 0).firstChild;
        if (text) text.textContent = 'once\n';
        commitEdit(ctx, apply);
        expect(sheet().value(0, 0)).toBe('once\n');
    });

    test('an editor a typed key opened reads its text, also after an edit that was cancelled', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: '5', A2: 'x' } });
        open(ctx, 0, 0);
        closeCellEditor(ctx);
        open(ctx, 0, 0, '5');
        commitEdit(ctx, apply);
        expect(sheet().value(0, 0)).toBe(5);
        // The key taken back leaves nothing, which empties the cell.
        open(ctx, 1, 0, '');
        commitEdit(ctx, apply);
        expect(sheet().value(1, 0)).toBeNull();
    });

    test("a cell a peer changed while it was open keeps the peer's text and look when nothing was typed", () => {
        const runs = [{ v: 'rich', bl: 1 as const }, { v: ' text' }];
        const { ctx, apply, sheet, batches } = grid({ id: 'S', cells: { A1: '007', A2: { s: runs } } });
        const peers: [number, Op[]][] = [
            [0, [{ kind: 'input', sheet: 'S', cells: [[0, 0, { v: 'theirs' }]] }]],
            [1, [{ kind: 'format', sheet: 'S', ranges: [[1, 0, 1, 0]], set: { it: 1 } }]],
        ];
        for (const [row, ops] of peers) {
            open(ctx, row, 0);
            apply(ops);
            commitEdit(ctx, apply);
        }
        expect(batches).toHaveLength(2);
        expect([0, 1].map((row) => sheet().value(row, 0))).toEqual(['theirs', 'rich text']);
    });

    test('a style given to a text, or taken from all of it, is a change', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: '007', A2: { s: [{ v: 'rich', bl: 1 }] } } });
        open(ctx, 0, 0).innerHTML = '<b>007</b>';
        commitEdit(ctx, apply);
        open(ctx, 1, 0).innerHTML = 'rich';
        commitEdit(ctx, apply);
        expect([0, 1].map((row) => sheet().content(row, 0))).toEqual([{ s: [{ v: '007', bl: 1 }] }, { v: 'rich' }]);
    });

    test.each([
        ['a number', '007', '007', '007'],
        ['a date', '2024-06-15', '2024-06-15', '2024-06-15'],
        ['an error', '#N/A', '#N/A', '#N/A'],
        ['a text that starts with an apostrophe', "'tis", "''tis", "'tis"],
        ['an apostrophe with text typed after it', "'tis", "''tis so", "'tis so"],
        ['an apostrophe whose styled word is deleted', "'s Hertog", "''s", "'s"],
        ['a number and an empty line', '007\n', '007\n<br>', '007\n'],
        ['a number with a digit typed after it, which is read', '007', '0078', 78],
        ['a number typed over it behind a quote, which is none of it', 'Total 5', "'007", '007'],
    ])('rich text with all its styling taken off stays the text it was: %s', (_, held, left, value) => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: { s: [{ v: held, bl: 1 }] } } });
        open(ctx, 0, 0).innerHTML = left;
        commitEdit(ctx, apply);
        expect([sheet().value(0, 0), sheet().content(0, 0)?.e]).toEqual([value, undefined]);
    });

    test('a quote typed over rich text is none of it, whatever the cell holds by then', () => {
        const rich = { s: [{ v: 'Total 5', bl: 1 as const }] };
        const { ctx, apply, sheet } = grid({
            id: 'S',
            cells: { A1: rich, A2: rich, A3: rich, A4: { s: [{ v: "'tis", bl: 1 }] } },
        });
        open(ctx, 0, 0).innerHTML = "<b>'007</b>";
        commitEdit(ctx, apply);
        open(ctx, 1, 0, "'0<b>07</b>");
        commitEdit(ctx, apply);
        const input = open(ctx, 2, 0);
        apply([{ kind: 'input', sheet: 'S', cells: [[2, 0, { v: 'theirs' }]] }]);
        input.innerHTML = "<b>'007</b>";
        commitEdit(ctx, apply);
        open(ctx, 3, 0).innerHTML = "<b>'007</b>";
        commitEdit(ctx, apply);
        expect([0, 1, 2, 3].map((row) => sheet().content(row, 0)?.s)).toEqual([
            [{ v: '007', bl: 1 }],
            [{ v: '0' }, { v: '07', bl: 1 }],
            [{ v: '007', bl: 1 }],
            [{ v: '007', bl: 1 }],
        ]);
    });

    test('a quote before rich text is not a part of it, but in the text format', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', looks: [['A3', { fa: '@' }]] });
        for (const row of [0, 2]) {
            editing(ctx, row, 0, "'0<b>07</b>");
            commitEdit(ctx, apply);
        }
        editing(ctx, 1, 0, "'<b>007</b>");
        commitEdit(ctx, apply);
        expect([0, 1, 2].map((row) => sheet().content(row, 0)?.s)).toEqual([
            [{ v: '0' }, { v: '07', bl: 1 }],
            [{ v: '007', bl: 1 }],
            [{ v: "'0" }, { v: '07', bl: 1 }],
        ]);
        editing(ctx, 3, 0, "<b>'</b>");
        commitEdit(ctx, apply);
        expect(sheet().content(3, 0)).toBeNull();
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

    test('a delete leaves the rows the filter leaves out, and deletes the rows hidden by hand', () => {
        const { ctx, apply, sheet } = grid({
            id: 'S',
            cells: { A1: 'h', A2: 'keep', A3: 'filtered', A4: 'by hand', A5: 'shown', A6: 'below' },
            rows: [[[3, 3], { hidden: 1 }]],
            records: {
                filter: { F: { rect: [0, 0, 5, 0] } },
                filterColumn: { FC: { filter: 'F', column: 0, rows: [[2, 2]] } },
            },
        });
        ctx.selections = [{ row: [1, 4], column: [0, 0] }];
        deleteLines(ctx, apply, true);
        expect([0, 1, 2].map((row) => sheet().value(row, 0))).toEqual(['h', 'filtered', 'below']);
    });

    test('every selection takes its lines: a delete of each, an insert beside each', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: 0, A2: 1, A3: 2, A4: 3, A5: 4 } });
        ctx.selections = [
            { row: [3, 3], column: [0, 0] },
            { row: [1, 1], column: [0, 0] },
        ];
        deleteLines(ctx, apply, true);
        expect([0, 1, 2].map((row) => sheet().value(row, 0))).toEqual([0, 2, 4]);
        ctx.selections = [
            { row: [0, 0], column: [0, 0] },
            { row: [2, 2], column: [0, 0] },
        ];
        insertLines(ctx, apply, true, false);
        expect([0, 1, 2, 3, 4].map((row) => sheet().value(row, 0))).toEqual([0, null, 2, 4, null]);
        insertLines(ctx, apply, true, true);
        expect([0, 1, 2, 3, 4, 5, 6].map((row) => sheet().value(row, 0))).toEqual([null, 0, null, null, 2, 4, null]);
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
        const rule = listRule(['a', 'b']);
        const { ctx, apply, sheet } = grid({
            id: 'S',
            records: {
                validation: {
                    v: { ranges: [[0, 0, 0, 0]], order: 'a0', rule },
                    w: { ranges: [[2, 0, 2, 0]], order: 'a1', rule },
                },
            },
        });
        fill(ctx, apply, [0, 0, 1, 0], [0, 0, 5, 0], false);
        // A1 and A2 hold nothing, so only their rules tell them apart: the tiling keeps them apart too.
        expect(sheet().records('validation').get('v')?.ranges).toEqual([
            [0, 0, 0, 0],
            [2, 0, 2, 0],
            [4, 0, 4, 0],
        ]);
        expect(sheet().records('validation').has('w')).toBe(false);
    });

    test('takes the landed cells out of a rule its source is not under, met only where it lands', () => {
        const rule = listRule(['a', 'b']);
        const down = grid({
            id: 'S',
            cells: { A1: 1 },
            records: { validation: { v: { ranges: [[5, 0, 5, 0]], order: 'a0', rule } } },
        });
        fill(down.ctx, down.apply, [0, 0, 0, 0], [0, 0, 9, 0], false);
        expect(down.sheet().records('validation').has('v')).toBe(false);
        const right = grid({
            id: 'S',
            cells: { A1: 1 },
            records: { validation: { v: { ranges: [[0, 3, 4, 3]], order: 'a0', rule } } },
        });
        fill(right.ctx, right.apply, [0, 0, 0, 0], [0, 0, 0, 3], false);
        expect(right.sheet().records('validation').get('v')?.ranges).toEqual([[1, 3, 4, 3]]);
    });

    test('down: each cell of the row lands on the rows under it, formulas reading the cells beside them', () => {
        const { ctx, apply, sheet } = grid(source);
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 2, 2], false);
        expect([1, 2].map((row) => [sheet().value(row, 0), sheet().value(row, 1), sheet().value(row, 2)])).toEqual([
            [1, 2, 'x'],
            [1, 2, 'x'],
        ]);
        expect(sheet().formula(2, 1)).toBe('=A3*2');
        expect(sheet().value(4, 1)).toBe('far');
    });

    test('a landing wears the look of its source whole: its keys set, the rest cleared', () => {
        const { ctx, apply, sheet } = grid(source);
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 2, 2], false);
        expect(sheet().look(1, 0)).toEqual({ bl: 1 });
        expect(sheet().look(2, 0)).toEqual({ bl: 1 });
        expect(sheet().look(1, 1)).toEqual({});
    });

    test('the batch lists its formats first, one for each look, and one input of a run a column', () => {
        const { ctx, apply, batches } = grid(source);
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 2, 2], false);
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
        fill(ctx, apply, [0, 0, 1, 0], [0, 0, 1, 2], false);
        expect([1, 2].map((at) => [sheet().value(0, at), sheet().value(1, at)])).toEqual([
            [1, 2],
            [1, 2],
        ]);
        expect(sheet().formula(1, 2)).toBe('=C1+1');
    });

    test('up and left land on the cells before the source', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { C3: 9 } });
        fill(ctx, apply, [2, 2, 2, 2], [0, 2, 2, 2], false);
        expect([0, 1].map((row) => sheet().value(row, 2))).toEqual([9, 9]);
        fill(ctx, apply, [2, 2, 2, 2], [2, 0, 2, 2], false);
        expect([0, 1].map((at) => sheet().value(2, at))).toEqual([9, 9]);
    });

    test('a source of more lines repeats tile by tile, also upward', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A3: 'a', A4: 'b' } });
        fill(ctx, apply, [2, 0, 3, 0], [2, 0, 6, 0], false);
        expect([4, 5, 6].map((row) => sheet().value(row, 0))).toEqual(['a', 'b', 'a']);
        fill(ctx, apply, [2, 0, 3, 0], [0, 0, 3, 0], false);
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
        fill(ctx, apply, [0, 0, 1, 0], [0, 0, 5, 0], false);
        expect([2, 3, 4, 5].map((row) => sheet().look(row, 0))).toEqual([{ bl: 1 }, { it: 1 }, { bl: 1 }, { it: 1 }]);
    });

    test('a tile before the source counts back from its corner', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A4: 'a', A5: 'b', A6: 'c', D2: 1, E2: 2, F2: 3 } });
        fill(ctx, apply, [3, 0, 5, 0], [1, 0, 5, 0], false);
        expect([1, 2].map((row) => sheet().value(row, 0))).toEqual(['b', 'c']);
        fill(ctx, apply, [1, 3, 2, 5], [1, 1, 2, 5], false);
        expect([1, 2].map((at) => sheet().value(1, at))).toEqual([2, 3]);
    });

    test('an empty source cell empties its landings', () => {
        const { ctx, apply, sheet } = grid(source);
        fill(ctx, apply, [3, 0, 3, 0], [1, 0, 3, 0], false);
        expect(sheet().content(1, 0)).toBeNull();
    });

    test('a target that is the source fills nothing, and a fill leaves the selection as it was', () => {
        const { ctx, apply, batches } = grid(source);
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 0, 2], false);
        expect(batches).toEqual([]);
        ctx.selections = [{ row: [1, 1], column: [1, 1], row_focus: 1, column_focus: 1 }];
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 2, 2], false);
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
        fill(down.ctx, down.apply, [0, 0, 0, 2], [0, 0, 5, 2], false);
        expect(column(down.sheet, 0)).toEqual(['a', 'a', 'a', 'a', 'out', 'a']);
        expect(column(down.sheet, 1)).toEqual(['b', 'b', 'b', 'b', null, 'b']);
        expect(column(down.sheet, 2)).toEqual(['c', 'c', 'c', 'c', null, 'c']);

        const right = grid(spec({ A2: 'r', B2: 'hid', A3: 'h', A5: 'f', C5: 'out' }));
        fill(right.ctx, right.apply, [1, 0, 4, 0], [1, 0, 4, 3], false);
        expect([0, 1, 2, 3].map((at) => right.sheet().value(1, at))).toEqual(['r', 'r', 'r', 'r']);
        expect([0, 1, 2, 3].map((at) => right.sheet().value(2, at))).toEqual(['h', 'h', 'h', 'h']);
        expect([0, 1, 2, 3].map((at) => right.sheet().value(4, at))).toEqual(['f', null, 'out', null]);

        const tiles = grid(spec({ A1: 1, A2: 2, B1: 'x' }));
        fill(tiles.ctx, tiles.apply, [0, 0, 1, 1], [0, 0, 5, 1], false);
        expect(column(tiles.sheet, 0)).toEqual([1, 2, 1, 2, null, 2]);
        expect(column(tiles.sheet, 1)).toEqual(['x', null, 'x', null, null, null]);
    });

    test('a source of more lines lands as runs where its cells repeat, and cell by cell where they differ', () => {
        const formulas = grid({ id: 'S', cells: { B1: 1, B2: 2, A1: '=B1*2', A2: '=B2*2' } });
        fill(formulas.ctx, formulas.apply, [0, 0, 1, 0], [0, 0, 9, 0], false);
        const [input] = formulas.batches[0].filter((op) => op.kind === 'input');
        expect(input.kind === 'input' && [input.runs?.map(([rect]) => rect), input.cells]).toEqual([
            [[2, 0, 9, 0]],
            undefined,
        ]);
        expect(formulas.sheet().formula(9, 0)).toBe('=B10*2');
        const mixed = grid({ id: 'S', cells: { A1: 'x', A2: 'x', A3: 'y' } });
        fill(mixed.ctx, mixed.apply, [0, 0, 2, 0], [0, 0, 8, 0], false);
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
        fill(values.ctx, values.apply, [0, 0, 1, 0], [0, 0, 5, 0], false);
        expect([2, 3, 4, 5].map((row) => values.sheet().value(row, 0))).toEqual([1, 2, 1, 2]);
        // A repeat that wraps from the source's last cell to its first: y, y ends where the next x lands.
        const wrapping = grid({ id: 'S', cells: { A1: 'x', A2: 'y', A3: 'y' } });
        fill(wrapping.ctx, wrapping.apply, [0, 0, 2, 0], [0, 0, 9, 0], false);
        expect([3, 4, 5, 6, 7, 8, 9].map((row) => wrapping.sheet().value(row, 0)).join('')).toBe('xyyxyyx');
    });

    test('a read-only grid fills nothing', () => {
        const { ctx, apply, batches } = grid(source);
        ctx.allowEdit = false;
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 2, 2], false);
        expect(batches).toEqual([]);
    });
});

describe('a fill that continues a series', () => {
    // What a fill handle drag of `source` over `target` leaves shown in the column or row it walks, from `from` to `to`.
    function continued(spec: SheetSpec, source: string, target: string) {
        const { ctx, apply, sheet } = grid({ id: 'S', ...spec });
        const [rect, over] = [source, target].map((range): Rect => {
            const parsed = parseA1Range(range);
            if (!parsed) throw new Error(range);
            return [parsed.start.row, parsed.start.column, parsed.end.row, parsed.end.column];
        });
        fill(ctx, apply, rect, over, true);
        const down = rect[1] === over[1] && rect[3] === over[3];
        const shown: string[] = [];
        for (let at = down ? over[0] : over[1]; at <= (down ? over[2] : over[3]); at += 1) {
            shown.push(down ? sheet().display(at, over[1]) : sheet().display(over[0], at));
        }
        return shown;
    }

    test('numbers go on along their trend, and a lone number repeats, as in Excel', () => {
        expect(continued({ cells: { A1: 1, A2: 2 } }, 'A1:A2', 'A1:A6')).toEqual(['1', '2', '3', '4', '5', '6']);
        expect(continued({ cells: { A1: 1, A2: 3 } }, 'A1:A2', 'A1:A4')).toEqual(['1', '3', '5', '7']);
        // The least-squares line through 1, 2 and 4 rises by 1.5 a cell and passes 2 1/3 in the middle.
        expect(continued({ cells: { A1: 1, A2: 2, A3: 4 } }, 'A1:A3', 'A1:A5').slice(3)).toEqual([
            '5.333333333',
            '6.833333333',
        ]);
        expect(continued({ cells: { A1: 0.1, A2: 0.2 } }, 'A1:A2', 'A1:A4')).toEqual(['0.1', '0.2', '0.3', '0.4']);
        expect(continued({ cells: { A1: 7 } }, 'A1', 'A1:A3')).toEqual(['7', '7', '7']);
    });

    test('an even source goes on to its own decimals, so each value equals the number typed', () => {
        const { ctx, apply, sheet } = grid({
            id: 'S',
            cells: { A1: 1, A2: 0.7, B1: 0.1, B2: 0.2, C1: 0.95, C2: 0.9, D1: '=MATCH(0.1,A1:A8,0)', D2: '=C8=0.6' },
        });
        fill(ctx, apply, [0, 0, 1, 2], [0, 0, 7, 2], true);
        expect([3, 4].map((row) => sheet().value(row, 0))).toEqual([0.1, -0.2]);
        expect([2, 6].map((row) => sheet().value(row, 1))).toEqual([0.3, 0.7]);
        expect(sheet().value(7, 2)).toBe(0.6);
        expect([sheet().value(0, 3), sheet().value(1, 3)]).toEqual([4, true]);
        // Below zero, through zero, and three source values whose differences differ in their last bits.
        const along = (cells: SheetSpec['cells'], source: number, rows: number) => {
            const filled = grid({ id: 'S', cells });
            fill(filled.ctx, filled.apply, [0, 0, source - 1, 0], [0, 0, rows - 1, 0], true);
            return Array.from({ length: rows - source }, (_, at) => filled.sheet().value(source + at, 0));
        };
        expect(along({ A1: -1, A2: -0.7 }, 2, 6)).toEqual([-0.4, -0.1, 0.2, 0.5]);
        expect(along({ A1: 100.1, A2: 100.2, A3: 100.3 }, 3, 5)).toEqual([100.4, 100.5]);
        expect(along({ A1: 1e-9, A2: 2e-9 }, 2, 8)).toEqual([3e-9, 4e-9, 5e-9, 6e-9, 7e-9, 8e-9]);
        expect(along({ A1: 1.5e-12, A2: 3e-12 }, 2, 4)).toEqual([4.5e-12, 6e-12]);
        expect(along({ A1: 9.5e-12, A2: 9e-12 }, 2, 40)).toEqual(
            Array.from({ length: 38 }, (_, at) => (85 - 5 * at) / 1e13),
        );
        expect(along({ A1: 2 ** 53, A2: 2 ** 53 + 2 }, 2, 4)).toEqual([2 ** 53 + 4, 2 ** 53 + 6]);
    });

    test('a long even run holds its decimals to the end, rising or falling, and never lands a negative zero', () => {
        const runs = [
            [0.95, 0.9, 30],
            [-3, -2.95, 60],
            [1, 1.1, 1_000],
            [100, 99.95, 2_000],
            [1_000, 999.99, 1_000],
            [10, 9.9, 100],
        ];
        for (let first = -3; first <= 3; first += 0.07) {
            for (const step of [-0.35, -0.1, 0.05, 0.15, 1.7, -2.45]) {
                const start = Math.round(first * 100) / 100;
                runs.push([start, Math.round((start + step) * 100) / 100, 40]);
            }
        }
        const drifted: string[] = [];
        for (const [first, second, rows] of runs) {
            const { ctx, apply, batches, sheet } = grid({ id: 'S', cells: { A1: first, A2: second } });
            fill(ctx, apply, [0, 0, 1, 0], [0, 0, rows - 1, 0], true);
            // The run counted in whole hundredths or tenths, where a number holds every step exactly.
            const scale = 10 ** Math.max(...[first, second].map((value) => String(value).split('.')[1]?.length ?? 0));
            const [from, to] = [first, second].map((value) => Math.round(value * scale));
            for (let row = 2; row < rows; row += 1) {
                const held = sheet().value(row, 0);
                if (held !== (from + (to - from) * row) / scale) drifted.push(`${first}, ${second}: ${held}`);
            }
            const sent = JSON.stringify(batches, (_, value) => (Object.is(value, -0) ? '-0' : value));
            if (sent.includes('"-0"')) drifted.push(`${first}, ${second}: a negative zero`);
        }
        expect(drifted).toEqual([]);
    });

    test('an uneven source goes on along its trend to 15 significant digits, as Excel holds it', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: 1, A2: 2, A3: 4, B1: -1, B2: -2, B3: -4 } });
        fill(ctx, apply, [0, 0, 2, 1], [0, 0, 5, 1], true);
        expect([3, 4, 5].map((row) => sheet().value(row, 0))).toEqual([
            5.33333333333333, 6.83333333333333, 8.33333333333333,
        ]);
        expect([3, 4, 5].map((row) => sheet().value(row, 1))).toEqual([
            -5.33333333333333, -6.83333333333333, -8.33333333333333,
        ]);
        // Steps of 2 and 1 average 1.5, which lands on whole numbers at a whole number's decimals: still uneven.
        expect(continued({ cells: { A1: 1, A2: 3, A3: 4 } }, 'A1:A3', 'A1:A4')[3]).toBe('5.666666667');
        expect(continued({ cells: { A1: 'Item 1', A2: 'Item 3', A3: 'Item 4' } }, 'A1:A3', 'A1:A4')[3]).toBe('Item 1');
        const tiny = grid({ id: 'S', cells: { A1: 1e-300, A2: 2e-300 } });
        fill(tiny.ctx, tiny.apply, [0, 0, 1, 0], [0, 0, 2, 0], true);
        expect(tiny.sheet().value(2, 0)).toBe(3e-300);
    });

    test('a date goes on by a day, dates by their step in days, and by months where they lie months apart', () => {
        const dated = (cells: SheetSpec['cells'], range: string): SheetSpec => ({
            cells,
            looks: [[range, { fa: 'yyyy-mm-dd' }]],
        });
        expect(continued(dated({ A1: 45322 }, 'A1'), 'A1', 'A1:A3')).toEqual([
            '2024-01-31',
            '2024-02-01',
            '2024-02-02',
        ]);
        expect(continued(dated({ A1: 45306, A2: 45313 }, 'A1:A2'), 'A1:A2', 'A1:A3')[2]).toBe('2024-01-29');
        expect(continued(dated({ A1: 45306, A2: 45337 }, 'A1:A2'), 'A1:A2', 'A1:A4')).toEqual([
            '2024-01-15',
            '2024-02-15',
            '2024-03-15',
            '2024-04-15',
        ]);
        // The month's end holds where a month is shorter, as in Excel: 31 January, 29 February, 31 March, 30 April.
        expect(continued(dated({ A1: 45322, A2: 45351 }, 'A1:A2'), 'A1:A2', 'A1:A5')).toEqual([
            '2024-01-31',
            '2024-02-29',
            '2024-03-31',
            '2024-04-30',
            '2024-05-31',
        ]);
        expect(continued(dated({ A1: 45306, A2: 45672 }, 'A1:A2'), 'A1:A2', 'A1:A3')[2]).toBe('2026-01-15');
        // A fill up mirrors one down, the first date's day held: 30 September to 31 December, as in Excel.
        expect(continued(dated({ A5: 45322, A6: 45351 }, 'A1:A6'), 'A5:A6', 'A1:A6')).toEqual([
            '2023-09-30',
            '2023-10-31',
            '2023-11-30',
            '2023-12-31',
            '2024-01-31',
            '2024-02-29',
        ]);
        // 10 January and 20 February lie a month and ten days apart, so they count by their 41 days.
        expect(continued(dated({ A1: 45301, A2: 45342 }, 'A1:A2'), 'A1:A2', 'A1:A3')[2]).toBe('2024-04-01');
    });

    test('a time goes on by an hour, times by their step, and a date with a time by a day', () => {
        const timed = { looks: [['A1:A9', { fa: 'h:mm' }]] } as const;
        expect(continued({ ...timed, cells: { A1: 0.375 } }, 'A1', 'A1:A3')).toEqual(['9:00', '10:00', '11:00']);
        expect(continued({ ...timed, cells: { A1: 0.375, A2: 0.395833333333333 } }, 'A1:A2', 'A1:A4')).toEqual([
            '9:00',
            '9:30',
            '10:00',
            '10:30',
        ]);
        // An hour is no whole number of 15-digit steps, so each is held to 15 digits, as Excel holds a typed time.
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: 0.375 }, looks: [['A1:A25', { fa: 'h:mm' }]] });
        fill(ctx, apply, [0, 0, 0, 0], [0, 0, 24, 0], true);
        expect([1, 24].map((row) => sheet().value(row, 0))).toEqual([0.416666666666667, 1.375]);
        const stamped = { cells: { A1: 45292.375 }, looks: [['A1:A9', { fa: 'yyyy-mm-dd h:mm' }]] } as const;
        expect(continued(stamped, 'A1', 'A1:A2')).toEqual(['2024-01-01 9:00', '2024-01-02 9:00']);
    });

    test('a text counts by the number it ends with, or else starts with, keeping its zeros and an ordinal', () => {
        expect(continued({ cells: { A1: 'Item 1' } }, 'A1', 'A1:A3')).toEqual(['Item 1', 'Item 2', 'Item 3']);
        expect(continued({ cells: { A1: 'Item 1', A2: 'Item 3' } }, 'A1:A2', 'A1:A4')).toEqual([
            'Item 1',
            'Item 3',
            'Item 5',
            'Item 7',
        ]);
        expect(continued({ cells: { A1: 'Item 09' } }, 'A1', 'A1:A3')).toEqual(['Item 09', 'Item 10', 'Item 11']);
        expect(continued({ cells: { A1: 'Item 001' } }, 'A1', 'A1:A2')).toEqual(['Item 001', 'Item 002']);
        expect(continued({ cells: { A1: 'x2y3' } }, 'A1', 'A1:A2')).toEqual(['x2y3', 'x2y4']);
        expect(continued({ cells: { A1: '1 apple' } }, 'A1', 'A1:A2')).toEqual(['1 apple', '2 apple']);
        expect(continued({ cells: { A1: 'a1b' } }, 'A1', 'A1:A2')).toEqual(['a1b', 'a1b']);
        expect(continued({ cells: { A1: '1st' } }, 'A1', 'A1:A4')).toEqual(['1st', '2nd', '3rd', '4th']);
        expect(continued({ cells: { A1: '10th' } }, 'A1', 'A1:A5')).toEqual(['10th', '11th', '12th', '13th', '14th']);
        expect(continued({ cells: { A1: '20th' } }, 'A1', 'A1:A4')).toEqual(['20th', '21st', '22nd', '23rd']);
    });

    test('weekday and month names go on by their list in the case they are written, short or long', () => {
        expect(continued({ cells: { A1: 'Mon' } }, 'A1', 'A1:A3')).toEqual(['Mon', 'Tue', 'Wed']);
        expect(continued({ cells: { A1: 'MON' } }, 'A1', 'A1:A2')).toEqual(['MON', 'TUE']);
        expect(continued({ cells: { A1: 'friday' } }, 'A1', 'A1:A3')).toEqual(['friday', 'saturday', 'sunday']);
        expect(continued({ cells: { A1: 'Mon', A2: 'Wed' } }, 'A1:A2', 'A1:A5')).toEqual([
            'Mon',
            'Wed',
            'Fri',
            'Sun',
            'Tue',
        ]);
        expect(continued({ cells: { A1: 'Nov' } }, 'A1', 'A1:A3')).toEqual(['Nov', 'Dec', 'Jan']);
        expect(continued({ cells: { A1: 'January' } }, 'A1', 'A1:A2')).toEqual(['January', 'February']);
        // "May" is short and long: it reads as the name beside it, and alone as a short one, as in Excel.
        expect(continued({ cells: { A1: 'May', A2: 'June' } }, 'A1:A2', 'A1:A4')).toEqual([
            'May',
            'June',
            'July',
            'August',
        ]);
        expect(continued({ cells: { A1: 'April', A2: 'May' } }, 'A1:A2', 'A1:A3')[2]).toBe('June');
        expect(continued({ cells: { A1: 'Apr', A2: 'May' } }, 'A1:A2', 'A1:A3')[2]).toBe('Jun');
        expect(continued({ cells: { A1: 'May' } }, 'A1', 'A1:A2')).toEqual(['May', 'Jun']);
    });

    test('in a source of mixed cells each run of one kind counts over its own places, as in Excel', () => {
        expect(continued({ cells: { A1: 1, A2: 'x' } }, 'A1:A2', 'A1:A6')).toEqual(['1', 'x', '1', 'x', '1', 'x']);
        expect(continued({ cells: { A1: 'Item 1', A2: 'x' } }, 'A1:A2', 'A1:A6')).toEqual([
            'Item 1',
            'x',
            'Item 2',
            'x',
            'Item 3',
            'x',
        ]);
        expect(continued({ cells: { A1: 1, A2: 2, A3: 'x' } }, 'A1:A3', 'A1:A6')).toEqual([
            '1',
            '2',
            'x',
            '3',
            '4',
            'x',
        ]);
        expect(continued({ cells: { A1: true, A2: 'Mon', A3: 'Item 1' } }, 'A1:A3', 'A1:A4')[3]).toBe('TRUE');
        expect(continued({ cells: { A1: 'Mon', A2: 'Item 1' } }, 'A1:A2', 'A1:A4')).toEqual([
            'Mon',
            'Item 1',
            'Tue',
            'Item 2',
        ]);
        // A date beside the same number in no date format: the date counts on and the number beside it repeats.
        const dated = { cells: { A1: 45_000, A2: 45_000 }, looks: [['A1', { fa: 'yyyy-mm-dd' }]] } as const;
        expect(continued(dated, 'A1:A2', 'A1:A4').slice(2)).toEqual(['2023-03-16', '45000']);
    });

    test('a fill up or left counts down, a numbered text by its size', () => {
        expect(continued({ cells: { A5: 1, A6: 2 } }, 'A5:A6', 'A1:A6')).toEqual(['-3', '-2', '-1', '0', '1', '2']);
        expect(continued({ cells: { A3: 'Item 1' } }, 'A3', 'A1:A3')).toEqual(['Item 1', 'Item 0', 'Item 1']);
        expect(continued({ cells: { C1: 'Mon', D1: 'Tue' } }, 'C1:D1', 'A1:D1')).toEqual(['Sat', 'Sun', 'Mon', 'Tue']);
        expect(continued({ cells: { A1: 'Mon', B1: 'Tue' } }, 'A1:B1', 'A1:D1')).toEqual(['Mon', 'Tue', 'Wed', 'Thu']);
    });

    test('each lane goes on alone, and a formula still names the cells beside where it lands', () => {
        const { ctx, apply, sheet } = grid({
            id: 'S',
            cells: { A1: 1, B1: 'Item 1', C1: '=A1*2', A2: 5, B2: 'Item 2' },
        });
        fill(ctx, apply, [0, 0, 1, 2], [0, 0, 3, 2], true);
        expect([2, 3].map((row) => [0, 1].map((column) => sheet().display(row, column)))).toEqual([
            ['9', 'Item 3'],
            ['13', 'Item 4'],
        ]);
        expect([sheet().formula(2, 2), sheet().value(2, 2), sheet().content(3, 2)]).toEqual(['=A3*2', 18, null]);
    });

    test('an error, a rich text and a link repeat, though their text ends in a number', () => {
        const link = { type: 'webpage', address: 'https://eigen.is' } as const;
        const { ctx, apply, sheet } = grid({
            id: 'S',
            cells: {
                A1: { v: '#N/A', e: 1 },
                B1: { s: [{ v: 'Item ', bl: 1 }, { v: '1' }] },
                C1: { v: 'Item 1', link },
            },
        });
        fill(ctx, apply, [0, 0, 0, 2], [0, 0, 2, 2], true);
        expect([sheet().content(2, 0), sheet().content(2, 1), sheet().content(2, 2)]).toEqual([
            { v: '#N/A', e: 1 },
            { s: [{ v: 'Item ', bl: 1 }, { v: '1' }] },
            { v: 'Item 1', link },
        ]);
    });

    test('Ctrl+D and Ctrl+R copy, as in Excel', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: 'Item 1', A2: 'Mon', B1: 1, B2: 2 } });
        fill(ctx, apply, [0, 0, 1, 1], [0, 0, 3, 1], false);
        expect([2, 3].map((row) => [sheet().value(row, 0), sheet().value(row, 1)])).toEqual([
            ['Item 1', 1],
            ['Mon', 2],
        ]);
    });

    test('a series keeps the looks and rules of the cells it repeats, and lands its looks as runs', () => {
        const rule = listRule(['a', 'b']);
        const { ctx, apply, sheet, batches } = grid({
            id: 'S',
            cells: { A1: 1, A2: 2, B1: { v: 'q', qp: 1 } },
            looks: [['A1:A2', { bl: 1, fa: '0.0' }]],
            records: { validation: { v: { ranges: [[0, 0, 1, 0]], order: 'a0', rule } } },
        });
        fill(ctx, apply, [0, 0, 1, 1], [0, 0, 99, 1], true);
        expect([sheet().display(99, 0), sheet().look(99, 0)]).toEqual(['100.0', { bl: 1, fa: '0.0' }]);
        expect(sheet().records('validation').get('v')?.ranges).toEqual([[0, 0, 99, 0]]);
        expect(batches).toHaveLength(1);
        const formats = batches[0].filter((op) => op.kind === 'format');
        expect(formats.map((op) => op.kind === 'format' && 'ranges' in op && op.ranges)).toEqual([
            [[2, 0, 99, 0]],
            [[2, 1, 99, 1]],
        ]);
        expect([sheet().content(4, 1), sheet().content(5, 1)]).toEqual([{ v: 'q', qp: 1 }, null]);
    });

    test('a series lands as one batch whose inverse puts back the bytes, and whose redo lands them again', () => {
        const book = workbookOf({ id: 'S', cells: { A1: 1, A2: 2, B1: 'Mon', C3: 'kept' }, merges: ['C4:C5'] });
        const ctx = bookContext(book, { allowEdit: true });
        const before = bytes(book);
        const made: Op[][] = [];
        fill(ctx, (ops) => made.push(ops) > 0, [0, 0, 1, 2], [0, 0, 9, 2], true);
        expect(made).toHaveLength(1);
        const batch = readEntry(JSON.stringify({ g: book.g, now: 45_000, seed: 1, ops: made[0] }));
        if (!batch) throw new Error('the fill wrote no batch the wire reads');
        const inverse = applyOps(book, batch.ops);
        const after = bytes(book);
        const redo = applyOps(book, inverse);
        expect(bytes(book)).toBe(before);
        applyOps(book, redo);
        expect(bytes(book)).toBe(after);
    });
});

describe('a fill over merged cells', () => {
    const merged = (sheet: ReturnType<typeof grid>['sheet']) =>
        [...sheet().records('merge').values()].map(({ rect }) => rect).sort((a, b) => a[0] - b[0] || a[1] - b[1]);

    // As in Excel, a merge the fill covers is replaced by what lands; one it would cut in two refuses it with a notice.
    test('a merge inside the target is taken out and its cells take their landings', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: 'a' }, merges: ['A3:A4'] });
        fill(ctx, apply, [0, 0, 0, 0], [0, 0, 4, 0], true);
        expect([1, 2, 3, 4].map((row) => sheet().value(row, 0))).toEqual(['a', 'a', 'a', 'a']);
        expect(merged(sheet)).toEqual([]);
    });

    test('a merge the target would cut in two refuses the fill with a notice', () => {
        const { ctx, apply, batches } = grid({ id: 'S', cells: { A1: 'a', B1: 'b' }, merges: ['A3:B4'] });
        fill(ctx, apply, [0, 0, 0, 0], [0, 0, 4, 0], true);
        expect(batches).toEqual([]);
        expect(ctx.warning).toBe('This edit would cut merged cells in two.');
    });

    test('a merge in the source is made again on every tile it fits whole, as in Excel', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A1: 'm', A2: 'n' }, merges: ['A1:B1'] });
        fill(ctx, apply, [0, 0, 1, 1], [0, 0, 4, 1], true);
        expect(merged(sheet)).toEqual([
            [0, 0, 0, 1],
            [2, 0, 2, 1],
            [4, 0, 4, 1],
        ]);
        expect([2, 3, 4].map((row) => sheet().value(row, 0))).toEqual(['m', 'n', 'm']);
        // A tile over a row the filter leaves out makes no merge, as that row takes nothing.
        const filtered = grid({
            id: 'S',
            cells: { A1: 'm', A2: 'n' },
            merges: ['A1:B1'],
            records: {
                filter: { f: { rect: [0, 0, 9, 1] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[2, 2]] } },
            },
        });
        fill(filtered.ctx, filtered.apply, [0, 0, 1, 1], [0, 0, 5, 1], true);
        expect(merged(filtered.sheet)).toEqual([
            [0, 0, 0, 1],
            [4, 0, 4, 1],
        ]);
        const tall = grid({ id: 'S', cells: { A1: 'm' }, merges: ['A1:A2'] });
        fill(tall.ctx, tall.apply, [0, 0, 1, 0], [0, 0, 4, 0], true);
        expect(merged(tall.sheet)).toEqual([
            [0, 0, 1, 0],
            [2, 0, 3, 0],
        ]);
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
        onFill(ctx, ctx.getRefs().globalCache, at, scrollEl, container);
        expect([preview.style.top, preview.style.height, preview.style.left, preview.style.width]).toEqual([
            '40px',
            '59px',
            '200px',
            '99px',
        ]);
        ctx.cellSelectExtending = true;
        onFillEnd(ctx, apply, ctx.getRefs().globalCache, at, scrollEl, container);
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
        onFill(ctx, ctx.getRefs().globalCache, inside, scrollEl, container);
        expect([preview.style.height, preview.style.width]).toEqual(['199px', '99px']);
        onFill(ctx, ctx.getRefs().globalCache, at, scrollEl, container);
        expect([preview.style.height, preview.style.width]).toEqual(['199px', '299px']);
        ctx.cellSelectExtending = true;
        onFillEnd(ctx, apply, ctx.getRefs().globalCache, at, scrollEl, container);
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

    test('a drop continues the series its selection starts, up as well as down', () => {
        const { ctx, apply, sheet } = grid({ id: 'S', cells: { A3: 1, A4: 2, B3: 'Mon', B4: 'Tue' } });
        dragFill(ctx, apply, { row: [2, 3], column: [0, 1] }, { row: [4, 5], column: [0, 1] }, 'down');
        expect([4, 5].map((at) => [sheet().value(at, 0), sheet().value(at, 1)])).toEqual([
            [3, 'Wed'],
            [4, 'Thu'],
        ]);
        dragFill(ctx, apply, { row: [2, 3], column: [0, 1] }, { row: [0, 1], column: [0, 1] }, 'up');
        expect([0, 1].map((at) => [sheet().value(at, 0), sheet().value(at, 1)])).toEqual([
            [-1, 'Sat'],
            [0, 'Sun'],
        ]);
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

    test('a refused fill leaves the selection as it was', () => {
        const { ctx, apply, batches } = grid({ id: 'S', cells: { A1: 'a', B1: 'b' }, merges: ['A3:B4'] });
        dragFill(ctx, apply, { row: [0, 0], column: [0, 1] }, { row: [1, 2], column: [0, 1] }, 'down');
        expect(batches).toEqual([]);
        expect(ctx.warning).toBe('This edit would cut merged cells in two.');
        expect(ctx.selections).toMatchObject([{ row: [0, 0], column: [0, 1], row_focus: 0, column_focus: 0 }]);

        const blocked = grid(row);
        dragFill(blocked.ctx, () => false, { row: [0, 0], column: [0, 1] }, { row: [1, 2], column: [0, 1] }, 'down');
        expect(blocked.ctx.selections).toMatchObject([{ row: [0, 0], column: [0, 1], row_focus: 0, column_focus: 0 }]);
    });
});
