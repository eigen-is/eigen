// The paste in the editor's terms: this tab's own copy and cut, a table from another program and plain text, each one
// batch read as the wire reads it and landed on the workbook the context reads.

import { describe, expect, spyOn, test } from 'bun:test';
import { parseA1Range } from '@workspace/formula/text';
import { MAX_RULE_RANGES } from '@workspace/lib/sheets';
import type { Rect } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { Sheet } from '../../../engine/book/handle';
import type { Context } from '../../../state/context';
import { handleCopy, handleCut } from '../../../state/events/copy';
import { consumePendingCopy } from '../../../state/modules/clipboard';
import { dropdownItems } from '../../../state/modules/data-validation';
import { normalizeSelection } from '../../../state/modules/selection';
import { pasteCells } from '../../../state/writers/paste/paste';
import * as typingModule from '../../../state/writers/typing';
import type { SheetSpec } from '../../book';
import { pastedHtmlFactory } from '../factories/pasted-html';
import { listRule, sourceRule } from '../factories/validations';
import { writerGrid } from '../factories/writer-grid';

installHappyDom();

function select(ctx: Context, ...ranges: string[]) {
    ctx.selections = normalizeSelection(
        ctx,
        ranges.map((range) => {
            const parsed = parseA1Range(range);
            if (!parsed) throw new Error(range);
            const { start, end } = parsed;
            return {
                row: [start.row, end.row],
                column: [start.column, end.column],
                row_focus: start.row,
                column_focus: start.column,
            };
        }),
    );
}

const selected = (ctx: Context) => ctx.selections?.map(({ row, column }) => [row, column]);

// A grid, and a paste into it of what the clipboard holds.
function pasting(...specs: SheetSpec[]) {
    const grid = writerGrid(...specs);
    const land = (at: string, held: { html?: string; text?: string; files?: File[] }, valuesOnly: boolean) => {
        select(grid.ctx, at);
        const data: Record<string, string> = { 'text/html': held.html ?? '', 'text/plain': held.text ?? '' };
        const clipboard = { getData: (type: string) => data[type] ?? '', files: held.files ?? [] };
        pasteCells(grid.ctx, grid.apply, grid.derive, clipboard, valuesOnly);
    };
    const paste = (at: string, held: { html?: string; text?: string; files?: File[] }) => land(at, held, false);
    // The values paste, whose key or menu row brings the text alone.
    const pasteValues = (at: string, text: string) => land(at, { text }, true);
    const pending = (cut: boolean, ranges: string[]) => {
        select(grid.ctx, ...ranges);
        if (cut) handleCut(grid.ctx);
        else handleCopy(grid.ctx);
        return consumePendingCopy();
    };
    // What a copy, or a cut, of the ranges puts on the clipboard's HTML, and what it puts there as plain text.
    const copy = (cut: boolean, ...ranges: string[]) => pending(cut, ranges)?.html ?? '';
    const copyText = (cut: boolean, ...ranges: string[]) => pending(cut, ranges)?.plainText ?? '';
    return { ...grid, paste, pasteValues, copy, copyText };
}

const link = { type: 'webpage', address: 'https://eigen.is' } as const;
const side = { style: 1, color: '#000000' } as const;

describe("a paste of this tab's copy", () => {
    test('lands values, looks, borders and links, and selects what it landed', () => {
        const { ctx, sheet, paste, copy } = pasting({
            cells: { A1: 1, B1: { v: 'go', link } },
            looks: [['A1', { bl: 1, bdb: side }]],
        });
        const html = copy(false, 'A1:B1');
        paste('C3', { html });
        expect([sheet().value(2, 2), sheet().look(2, 2)]).toEqual([1, { bl: 1, bdb: side }]);
        expect(sheet().links([2, 3, 2, 3])).toEqual([{ row: 2, column: 3, link }]);
        expect(selected(ctx)).toEqual([
            [
                [2, 2],
                [2, 3],
            ],
        ]);
    });

    test('a borderless cell takes the border its landing had away, and a plain one its look', () => {
        const { sheet, paste, copy } = pasting({ cells: { A1: 1 }, looks: [['C1', { bdt: side, it: 1 }]] });
        paste('C1', { html: copy(false, 'A1') });
        expect(sheet().look(0, 2)).toEqual({});
    });

    test('a formula reads the cells beside where it lands: relative refs shift, absolute ones stay', () => {
        const { sheet, paste, copy } = pasting({
            cells: { A1: 1, A2: 2, B1: '=A1+$A$1', C1: '=SUM(A1:A2)' },
        });
        paste('B2', { html: copy(false, 'B1:C1') });
        expect([sheet().formula(1, 1), sheet().formula(1, 2)]).toEqual(['=A2+$A$1', '=SUM(A2:A3)']);
        expect(sheet().value(1, 1)).toBe(3);
    });

    test('a merge in the copy lands where the copy lands', () => {
        const { sheet, paste, copy } = pasting({ cells: { A1: 'm' }, merges: ['A1:B2'] });
        paste('D4', { html: copy(false, 'A1:B2') });
        expect([sheet().merge(4, 4), sheet().merge(0, 0), sheet().value(3, 3)]).toEqual([
            [3, 3, 4, 4],
            [0, 0, 1, 1],
            'm',
        ]);
    });

    test('tiles over a selection that holds the copy a whole number of times, and lands once on any other', () => {
        const tiled = pasting({ cells: { A1: 1, A2: 2 } });
        const html = tiled.copy(false, 'A1:A2');
        tiled.paste('C1:D4', { html });
        expect([0, 1, 2, 3].map((row) => [tiled.sheet().value(row, 2), tiled.sheet().value(row, 3)])).toEqual([
            [1, 1],
            [2, 2],
            [1, 1],
            [2, 2],
        ]);
        tiled.paste('F1:F3', { html });
        expect([0, 1, 2].map((row) => tiled.sheet().value(row, 5))).toEqual([1, 2, null]);
        expect(selected(tiled.ctx)).toEqual([
            [
                [0, 1],
                [5, 5],
            ],
        ]);
    });

    test('a column of one formula lands as one run', () => {
        const { batches, paste, copy } = pasting({
            cells: Object.fromEntries(Array.from({ length: 50 }, (_, at) => [`A${at + 1}`, `=B${at + 1}*2`])),
        });
        paste('C1', { html: copy(false, 'A1:A50') });
        const input = batches[0].find((op) => op.kind === 'input');
        expect(input).toEqual({ kind: 'input', sheet: 's1', texts: ['=RC[1]*2'], runs: [[[0, 2, 49, 2], { f: 0 }]] });
    });

    test('tiles as fill does: one copied cell over a column lands as one run, two that alternate as one run each', () => {
        const one = pasting({ cells: { A1: 7 }, looks: [['A1', { bl: 1 }]] });
        one.paste('B1:B10000', { html: one.copy(false, 'A1') });
        const [looks, input] = one.batches[0];
        expect(input).toEqual({ kind: 'input', sheet: 's1', runs: [[[0, 1, 9999, 1], { v: 7 }]] });
        expect(looks).toMatchObject({ kind: 'format', ranges: [[0, 1, 9999, 1]], set: { bl: 1 } });
        const two = pasting({ cells: { A1: 1, A2: 1, B1: 2 } });
        two.paste('C1:D4', { html: two.copy(false, 'A1:B2') });
        expect(two.batches[0].find((op) => op.kind === 'input')).toEqual({
            kind: 'input',
            sheet: 's1',
            runs: [[[0, 2, 3, 2], { v: 1 }]],
            cells: [
                [0, 3, { v: 2 }],
                [1, 3, null],
                [2, 3, { v: 2 }],
                [3, 3, null],
            ],
        });
    });

    test('cells that hold one value but wear two looks land as two runs, each in its own look', () => {
        const { sheet, paste, copy } = pasting({ cells: { A1: 1, A2: 1 }, looks: [['A1', { bl: 1 }]] });
        paste('C1', { html: copy(false, 'A1:A2') });
        expect([sheet().look(0, 2).bl, sheet().look(1, 2).bl]).toEqual([1, undefined]);
    });

    test('a merge in the copy that would land across a row the filter leaves out is not made', () => {
        const grid = pasting(
            {
                records: {
                    filter: { f: { rect: [0, 3, 9, 3] } },
                    filterColumn: { c: { filter: 'f', column: 3, rows: [[1, 1]] } },
                },
            },
            { cells: { A1: 'm' }, merges: ['A1:A2'] },
        );
        grid.ctx.currentSheetId = 's2';
        const html = grid.copy(false, 'A1:A2');
        grid.ctx.currentSheetId = 's1';
        grid.paste('D1', { html });
        grid.paste('D3', { html });
        expect([grid.sheet().merge(0, 3), grid.sheet().merge(2, 3)]).toEqual([undefined, [2, 3, 3, 3]]);
    });

    test('a copy of several ranges lands the values of its formulas', () => {
        const { sheet, paste, copy } = pasting({ cells: { A1: 2, B1: '=A1*3', A2: 5, B2: '=A2*3' } });
        paste('D1', { html: copy(false, 'A1:B1', 'A2:B2') });
        expect([sheet().value(0, 4), sheet().formula(0, 4), sheet().value(1, 4)]).toEqual([6, null, 15]);
    });

    test('a copy from another sheet lands its formulas reading the sheet they land on', () => {
        const grid = pasting({ cells: { A1: 1, B1: '=A1+1' } }, { cells: { A1: 10 } });
        const html = grid.copy(false, 'B1');
        grid.ctx.currentSheetId = 's2';
        grid.paste('B1', { html });
        expect([grid.sheet('s2').formula(0, 1), grid.sheet('s2').value(0, 1)]).toEqual(['=A1+1', 11]);
    });

    // The one rule of every writer over a range: a row the filter leaves out keeps what it holds.
    test('lands on every row but those the filter leaves out', () => {
        const grid = pasting(
            {
                cells: { D2: 'kept' },
                rows: [[[2, 2], { hidden: 1 }]],
                records: {
                    filter: { f: { rect: [0, 3, 9, 3] } },
                    filterColumn: { c: { filter: 'f', column: 3, rows: [[1, 1]] } },
                },
            },
            { cells: { A1: 1, A2: 2, A3: 3 } },
        );
        grid.ctx.currentSheetId = 's2';
        const html = grid.copy(false, 'A1:A3');
        grid.ctx.currentSheetId = 's1';
        grid.paste('D1', { html });
        expect([0, 1, 2].map((row) => grid.sheet().value(row, 3))).toEqual([1, 'kept', 3]);
    });

    test('a copy, a table or a text pasted onto rows the filter leaves out lands nothing, and says nothing', () => {
        const grid = pasting(
            {
                cells: { D2: 'kept' },
                records: {
                    filter: { f: { rect: [0, 3, 9, 3] } },
                    filterColumn: { c: { filter: 'f', column: 3, rows: [[1, 1]] } },
                },
            },
            { cells: { A1: 1 } },
        );
        grid.ctx.currentSheetId = 's2';
        const html = grid.copy(false, 'A1');
        grid.ctx.currentSheetId = 's1';
        grid.paste('D2', { html });
        grid.paste('D2', { html: '<table><tr><td>table</td></tr></table>' });
        grid.paste('D2', { text: 'text' });
        expect([grid.batches, grid.ctx.warning, grid.sheet().value(1, 3)]).toEqual([[], undefined, 'kept']);
    });

    test('a paste that would cut a merge in two is refused, and one over a whole merge replaces it', () => {
        const { ctx, sheet, batches, paste, copy } = pasting({ cells: { A1: 1, A2: 2 }, merges: ['C2:D2', 'F1:G2'] });
        const html = copy(false, 'A1:A2');
        paste('C1', { html });
        expect(ctx.warning).toBe('This edit would cut merged cells in two.');
        expect(batches).toEqual([]);
        paste('F1:G2', { html });
        expect([sheet().merge(0, 5), sheet().value(1, 6)]).toEqual([undefined, 2]);
    });

    test('lands the live cells of its copy, and its table as a table once the copied sheet is gone', () => {
        const grid = pasting({ cells: { A1: 1 } }, { id: 'gone', cells: { A1: 'x' } });
        const html = grid.copy(false, 'A1');
        grid.apply([{ kind: 'input', sheet: 's1', cells: [[0, 0, { v: 2 }]] }]);
        grid.paste('B1', { html });
        expect(grid.sheet().value(0, 1)).toBe(2);
        grid.ctx.currentSheetId = 'gone';
        const other = grid.copy(false, 'A1');
        grid.ctx.currentSheetId = 's1';
        grid.apply([{ kind: 'sheet', delete: ['gone'] }]);
        grid.paste('C1', { html: other });
        expect(grid.sheet().value(0, 2)).toBe('x');
    });
});

describe("the rules a paste of this tab's copy carries", () => {
    // With a color, which a rule carries whole.
    const list = listRule([{ text: 'a', color: '#fb2c36' }, 'b']);
    const validation = (ranges: Rect[], order = 'a0') => ({ ranges, order, rule: list });
    const ids = (sheet: Sheet, row: number, column: number) =>
        sheet.rulesIn('validation', [row, column, row, column]).map(({ id }) => id);

    test('on one sheet the landed cells join the rules of their source, and leave the rules it is not under', () => {
        const { sheet, paste, copy } = pasting({
            records: { validation: { v: validation([[0, 0, 1, 0]]), old: validation([[0, 2, 4, 2]]) } },
        });
        paste('C1', { html: copy(false, 'A1:A2') });
        expect(sheet().records('validation').get('v')?.ranges).toEqual([
            [0, 0, 1, 0],
            [0, 2, 1, 2],
        ]);
        expect(sheet().records('validation').get('old')?.ranges).toEqual([[2, 2, 4, 2]]);
    });

    test('a copy from another sheet lands its rules as new rules on the sheet it lands on', () => {
        const grid = pasting({}, { id: 'there', records: { validation: { v: validation([[0, 0, 0, 0]]) } } });
        grid.ctx.currentSheetId = 'there';
        const html = grid.copy(false, 'A1');
        grid.ctx.currentSheetId = 's1';
        grid.paste('B2', { html });
        const [[id, rule]] = [...grid.sheet().records('validation')];
        expect([id === 'v', rule.ranges, rule.rule]).toEqual([false, [[1, 1, 1, 1]], list]);
        expect(grid.sheet('there').records('validation').get('v')?.ranges).toEqual([[0, 0, 0, 0]]);
    });

    test('a list from cells lands on another sheet reading the same cells', () => {
        const rule = sourceRule('there', [0, 1, 1, 1]);
        const there = {
            id: 'there',
            cells: { B1: 'x', B2: 'y' },
            records: { validation: { v: { ...validation([[0, 0, 0, 0]]), rule } } },
        };
        const grid = pasting({}, there);
        grid.ctx.currentSheetId = 'there';
        const html = grid.copy(false, 'A1');
        grid.ctx.currentSheetId = 's1';
        grid.paste('B2', { html });
        const [[, landed]] = [...grid.sheet().records('validation')];
        expect([...dropdownItems(grid.ctx, landed.rule).options.keys()]).toEqual(['x', 'y']);
    });

    test('a rule under only the last cells of a copy lands with them', () => {
        const { sheet, paste, copy } = pasting({ records: { validation: { v: validation([[2, 0, 2, 0]]) } } });
        paste('C1', { html: copy(false, 'A1:A3') });
        expect(sheet().records('validation').get('v')?.ranges).toEqual([
            [2, 0, 2, 0],
            [2, 2, 2, 2],
        ]);
    });

    test('a copy from a sheet without rules takes the landed cells out of the rules where it lands', () => {
        const grid = pasting({ records: { validation: { v: validation([[0, 0, 4, 0]]) } } }, { id: 'there' });
        grid.ctx.currentSheetId = 'there';
        const html = grid.copy(false, 'A1:A2');
        grid.ctx.currentSheetId = 's1';
        grid.paste('A2', { html });
        expect(grid.sheet().records('validation').get('v')?.ranges).toEqual([
            [0, 0, 0, 0],
            [3, 0, 4, 0],
        ]);
    });

    test('a copy tiled over a larger range takes its last cell out of a rule met only there', () => {
        const { sheet, paste, copy } = pasting({
            cells: { A1: 1 },
            records: { validation: { v: validation([[9, 2, 9, 2]]) } },
        });
        paste('C1:C10', { html: copy(false, 'A1') });
        expect(sheet().records('validation').has('v')).toBe(false);
    });

    test('two copied cells that hold and wear the same but lie under other rules tile apart', () => {
        const { sheet, paste, copy } = pasting({ records: { validation: { v: validation([[0, 0, 0, 0]]) } } });
        paste('C1:C4', { html: copy(false, 'A1:A2') });
        expect([0, 1, 2, 3].map((row) => ids(sheet(), row, 2))).toEqual([['v'], [], ['v'], []]);
    });

    test('a paste that would split a rule past the ranges it may hold is refused before a batch', () => {
        const { ctx, batches, paste, copy } = pasting({ records: { validation: { v: validation([[0, 0, 0, 0]]) } } });
        // The rule lands on every other row, and no two of those join.
        paste(`C1:C${2 * MAX_RULE_RANGES}`, { html: copy(false, 'A1:A2') });
        expect(ctx.warning).toBe('This would split a rule into too many ranges.');
        expect(batches).toEqual([]);
    });
});

// The browser's plain paste, and the menu's Paste values only, leave the text of a copy alone on the clipboard.
describe("a values paste of this tab's copy", () => {
    const list = listRule(['a', 'b']);
    const column = (sheet: Sheet, at: number, rows: number) =>
        Array.from({ length: rows }, (_, row) => sheet.value(row, at));

    test('lands the full value of a formula, not what it shows, and leaves the look it lands on', () => {
        const { ctx, sheet, batches, pasteValues, copyText } = pasting({
            cells: { A1: '=1/3' },
            looks: [
                ['A1', { fa: '0.00', bl: 1, bdb: side }],
                ['C1', { it: 1, bg: '#ff0000' }],
            ],
        });
        const text = copyText(false, 'A1');
        expect(text).toBe('0.33');
        pasteValues('C1', text);
        expect([sheet().value(0, 2), sheet().formula(0, 2)]).toEqual([1 / 3, null]);
        expect(sheet().look(0, 2)).toEqual({ it: 1, bg: '#ff0000' });
        expect([batches.length, selected(ctx)]).toEqual([
            1,
            [
                [
                    [0, 0],
                    [2, 2],
                ],
            ],
        ]);
    });

    test('brings no link, rich runs, quote mark, merge or rule of the copy', () => {
        const { sheet, pasteValues, copyText } = pasting({
            cells: { A1: { v: 'go', link }, A2: { s: [{ v: 'ri', bl: 1 }, { v: 'ch' }] }, A3: { v: '007', qp: 1 } },
            merges: ['A1:B1'],
            records: { validation: { v: { ranges: [[0, 0, 2, 0]], order: 'a0', rule: list } } },
        });
        pasteValues('D1', copyText(false, 'A1:B3'));
        expect([0, 1, 2].map((row) => sheet().content(row, 3))).toEqual([{ v: 'go' }, { v: 'rich' }, { v: '007' }]);
        expect([sheet().merge(0, 3), sheet().rulesIn('validation', [0, 3, 2, 4])]).toEqual([undefined, []]);
    });

    test('keeps the rules and the links of the cells it lands on, and their other cells tile as one', () => {
        const { sheet, pasteValues, copyText } = pasting({
            cells: { A1: 7, C2: { v: 'go', link } },
            records: { validation: { v: { ranges: [[0, 2, 3, 2]], order: 'a0', rule: list } } },
        });
        pasteValues('C1:C4', copyText(false, 'A1'));
        expect([0, 1, 2, 3].map((row) => sheet().content(row, 2))).toEqual([
            { v: 7 },
            { v: 7, link },
            { v: 7 },
            { v: 7 },
        ]);
        expect(sheet().records('validation').get('v')?.ranges).toEqual([[0, 2, 3, 2]]);
    });

    test('an error lands as that error, a text that looks like a formula as text, and an empty cell empties', () => {
        const { sheet, pasteValues, copyText } = pasting({
            cells: { A1: '=1/0', A2: { v: '=1+1' }, A4: true, C3: 'old' },
        });
        pasteValues('C1', copyText(false, 'A1:A4'));
        expect([0, 1, 2, 3].map((row) => sheet().content(row, 2))).toEqual([
            { v: '#DIV/0!', e: 1 },
            { v: '=1+1' },
            null,
            { v: true },
        ]);
    });

    test('tiles over a selection that holds the copy a whole number of times', () => {
        const { sheet, pasteValues, copyText } = pasting({ cells: { A1: '=1+1', A2: 3 }, looks: [['A1', { bl: 1 }]] });
        pasteValues('C1:D4', copyText(false, 'A1:A2'));
        expect([column(sheet(), 2, 4), column(sheet(), 3, 4)]).toEqual([
            [2, 3, 2, 3],
            [2, 3, 2, 3],
        ]);
    });

    test('one value copied from cells of two looks and rules lands as one run', () => {
        const { batches, pasteValues, copyText } = pasting({
            cells: { A1: 1, A2: 1 },
            looks: [['A1', { bl: 1 }]],
            records: { validation: { v: { ranges: [[0, 0, 0, 0]], order: 'a0', rule: list } } },
        });
        pasteValues('C1', copyText(false, 'A1:A2'));
        expect(batches).toEqual([[{ kind: 'input', sheet: 's1', runs: [[[0, 2, 1, 2], { v: 1 }]] }]]);
    });

    test('several copied ranges land their values', () => {
        const { sheet, pasteValues, copyText } = pasting({
            cells: { A1: 2, B1: '=A1/3', A3: { v: 'go', link }, B3: 5 },
            looks: [['A1', { bl: 1 }]],
        });
        pasteValues('D1', copyText(false, 'A1:B1', 'A3:B3'));
        expect([column(sheet(), 3, 2), column(sheet(), 4, 2)]).toEqual([
            [2, 'go'],
            [2 / 3, 5],
        ]);
        expect([sheet().look(0, 3), sheet().content(1, 3)]).toEqual([{}, { v: 'go' }]);
    });

    test('leaves out the rows a filter leaves out, of the copy and of where it lands', () => {
        const filter = (at: number): SheetSpec['records'] => ({
            filter: { [`f${at}`]: { rect: [0, at, 9, at] } },
            filterColumn: { [`c${at}`]: { filter: `f${at}`, column: at, rows: [[1, 1]] } },
        });
        const grid = pasting(
            { cells: { D2: { v: 'kept', link } }, records: filter(3) },
            { cells: { A1: 1, A2: 'out', A3: 3, A4: 4 }, records: filter(0) },
        );
        grid.ctx.currentSheetId = 's2';
        const text = grid.copyText(false, 'A1:A4');
        grid.ctx.currentSheetId = 's1';
        grid.pasteValues('D1', text);
        expect(column(grid.sheet(), 3, 4)).toEqual([1, 'kept', 4, null]);
    });

    test('a merge it covers stays, and only its first cell is written', () => {
        const { sheet, pasteValues, copyText } = pasting({
            cells: { A1: 1, A2: 2, A3: 3, B1: 4, B2: 5, B3: 6, E2: { v: 'under', link } },
            merges: ['D1:E2'],
        });
        pasteValues('D1', copyText(false, 'A1:B3'));
        expect(sheet().merge(1, 4)).toEqual([0, 3, 1, 4]);
        expect([column(sheet(), 3, 3), column(sheet(), 4, 3)]).toEqual([
            [1, null, 3],
            [null, 'under', 6],
        ]);
    });

    test('a paste that would cut a merge in two is refused', () => {
        const { ctx, batches, pasteValues, copyText } = pasting({ cells: { A1: 1 }, merges: ['C1:D1'] });
        pasteValues('D1', copyText(false, 'A1:A2'));
        expect([batches, ctx.warning]).toEqual([[], 'This edit would cut merged cells in two.']);
    });

    test.each([
        ['a tab', 'a\tb'],
        ['a line break', 'two\nlines'],
        ['a leading quote', '"Hi" she said'],
        ['a carriage return', 'one\r\ntwo'],
    ])('a cell holding %s is one cell still, with \\r\\n between the lines of the clipboard', (_, held) => {
        const { sheet, pasteValues, copyText } = pasting({
            cells: { A1: held, A2: '=1/3' },
            looks: [['A2', { fa: '0.0' }]],
        });
        const text = copyText(false, 'A1:A2').replace(/\r\n?|\n/g, '\r\n');
        pasteValues('C1', text);
        expect(column(sheet(), 2, 3)).toEqual([held, 1 / 3, null]);
    });

    test('another text, a copy of nothing and a copy whose sheet is gone are typed as text', () => {
        const grid = pasting(
            { cells: { A1: '=1/3', C1: 'old' }, looks: [['A1', { fa: '0.00' }]] },
            { id: 'gone', cells: { A1: '=2/3' }, looks: [['A1', { fa: '0.00' }]] },
        );
        grid.copy(false, 'A1');
        grid.pasteValues('B1', '0.34');
        expect(grid.sheet().value(0, 1)).toBe(0.34);
        const empty = grid.copyText(false, 'F1');
        grid.pasteValues('C1', empty);
        expect([empty, grid.sheet().value(0, 2)]).toEqual(['', 'old']);
        grid.ctx.currentSheetId = 'gone';
        const text = grid.copyText(false, 'A1');
        grid.ctx.currentSheetId = 's1';
        grid.apply([{ kind: 'sheet', delete: ['gone'] }]);
        grid.pasteValues('D1', text);
        expect(grid.sheet().value(0, 3)).toBe(0.67);
    });

    test.each([
        ['alone is typed as text', {}, 5],
        [
            'beside a file leaves the grid to the file',
            { files: [new File(['x'], 'a.png', { type: 'image/png' })] },
            null,
        ],
        [
            "beside another program's table lands that table",
            { html: '<table><tr><td>theirs</td></tr></table>' },
            'theirs',
        ],
    ])('⌘V of the same text %s, not our cell', (_, beside, landed) => {
        const { sheet, apply, paste, copyText } = pasting({ cells: { A1: 5 } });
        const text = copyText(false, 'A1');
        apply([{ kind: 'input', sheet: 's1', cells: [[0, 0, { v: 9 }]] }]);
        paste('C1', { text, ...beside });
        expect(sheet().value(0, 2)).toBe(landed);
    });

    test('onto rows the filter leaves out lands nothing, and leaves the selection', () => {
        const { ctx, batches, pasteValues, copyText } = pasting({
            cells: { A1: 1, B1: 2 },
            records: {
                filter: { f: { rect: [0, 3, 9, 3] } },
                filterColumn: { c: { filter: 'f', column: 3, rows: [[1, 1]] } },
            },
        });
        pasteValues('D2', copyText(false, 'A1:B1'));
        expect([batches, selected(ctx)]).toEqual([
            [],
            [
                [
                    [1, 1],
                    [3, 3],
                ],
            ],
        ]);
    });

    test('a cell a merge covers in the copy reads as empty', () => {
        const { sheet, pasteValues, copyText } = pasting({
            cells: { A1: 1, B1: 'hidden', A2: 'hidden too', B2: 'hidden', A3: 3, D1: 'old', E1: 'old', D2: 'old' },
            merges: ['A1:B2'],
        });
        pasteValues('D1', copyText(false, 'A1:B3'));
        expect([column(sheet(), 3, 3), column(sheet(), 4, 3)]).toEqual([
            [1, null, 3],
            [null, null, null],
        ]);
    });

    test('a pending cut lands its exact values, and stays pending', () => {
        const { ctx, sheet, pasteValues, copyText } = pasting({
            cells: { A1: '=1/3' },
            looks: [['A1', { fa: '0.00' }]],
        });
        pasteValues('C1', copyText(true, 'A1'));
        expect([sheet().value(0, 2), sheet().value(0, 0), ctx.copyState?.cut]).toEqual([1 / 3, 1 / 3, true]);
    });

    test('a read-only grid takes none', () => {
        const { ctx, batches, pasteValues, copyText } = pasting({ cells: { A1: 1 } });
        const text = copyText(false, 'A1');
        ctx.allowEdit = false;
        pasteValues('C1', text);
        expect(batches).toEqual([]);
    });
});

describe("a paste of this tab's cut", () => {
    test('moves the block once, as one move, and the cut is over', () => {
        const { ctx, sheet, batches, paste, copy } = pasting({ cells: { A1: 1, B1: '=A1*2', D1: '=A1' } });
        const html = copy(true, 'A1:B1');
        expect(batches).toEqual([]);
        paste('A3', { html });
        expect(batches).toEqual([
            [{ kind: 'move', sheet: 's1', from: [0, 0, 0, 1], toSheet: 's1', toRow: 2, toColumn: 0 }],
        ]);
        expect([sheet().value(0, 0), sheet().value(2, 0), sheet().formula(2, 1), sheet().formula(0, 3)]).toEqual([
            null,
            1,
            '=A3*2',
            '=A3',
        ]);
        expect([ctx.copyState, selected(ctx)]).toEqual([
            undefined,
            [
                [
                    [2, 2],
                    [0, 1],
                ],
            ],
        ]);
        paste('A5', { html });
        expect(sheet().value(4, 0)).toBe(1);
    });

    test('lands at the first cell of the selection, wherever its active cell is', () => {
        const { ctx, sheet, apply, derive, copy } = pasting({ cells: { A1: 1 } });
        const html = copy(true, 'A1');
        select(ctx, 'C3:D4');
        ctx.selections = ctx.selections?.map((held) => ({ ...held, row_focus: 3, column_focus: 3 }));
        const clipboard = { getData: (type: string) => (type === 'text/html' ? html : ''), files: [] };
        pasteCells(ctx, apply, derive, clipboard, false);
        expect(sheet().value(2, 2)).toBe(1);
    });

    test('a cut a merge refused stays, so it can land elsewhere', () => {
        const { ctx, sheet, paste, copy } = pasting({ cells: { A1: 1 }, merges: ['C1:D1'] });
        const html = copy(true, 'A1:A2');
        paste('D1', { html });
        expect(ctx.copyState?.cut).toBe(true);
        paste('F1', { html });
        expect(sheet().value(0, 5)).toBe(1);
    });

    test('moves to another sheet, where its formulas read the cells they read', () => {
        const grid = pasting({ cells: { A1: 4, B1: '=A1+C1', C1: 1 } }, {});
        const html = grid.copy(true, 'A1:B1');
        grid.ctx.currentSheetId = 's2';
        grid.paste('A1', { html });
        expect([grid.sheet('s2').formula(0, 1), grid.sheet('s2').value(0, 1)]).toEqual(['=A1+Sheet1!C1', 5]);
    });

    test('a cut of several ranges is refused, and a read-only grid cuts as it copies', () => {
        const grid = pasting({ cells: { A1: 1 } });
        grid.copy(true, 'A1', 'C1');
        expect([grid.ctx.copyState, grid.ctx.warning]).toEqual([
            undefined,
            "This action won't work on multiple selections.",
        ]);
        grid.ctx.allowEdit = false;
        grid.copy(true, 'A1');
        expect(grid.ctx.copyState?.cut).toBe(false);
    });
});

describe('a paste of a table from another program', () => {
    const table = (body: string, style = '') =>
        `<html><head><style>${style}</style></head><body><table>${body}</table></body></html>`;

    test('lands numbers as numbers at the selection, and selects the table', () => {
        const { ctx, sheet, paste } = pasting({});
        paste('C3', { html: pastedHtmlFactory('Excel') });
        expect([sheet().value(2, 2), sheet().value(2, 3), sheet().value(5, 2)]).toEqual([1, 2, 5]);
        expect(selected(ctx)).toEqual([
            [
                [2, 5],
                [2, 4],
            ],
        ]);
    });

    test('a text is what the table shows: an apostrophe stays, and a date without its year is no date', () => {
        const { sheet, paste } = pasting({});
        paste('A1', { html: table("<tr><td>'t Hart</td><td>15-Jun</td><td>15-Jun-24</td><td>#N/A</td></tr>") });
        expect([0, 1, 2, 3].map((column) => sheet().content(0, column))).toEqual([
            { v: "'t Hart" },
            { v: '15-Jun' },
            { v: 45458 },
            { v: '#N/A', e: 1 },
        ]);
    });

    test("reads a look from the cell's class rule and from its own style, and a percent's format from its text", () => {
        const style = `<!--td {color:black;font-weight:400;}
.xl65 {font-weight:700;}
.xl66 {color:#ED7D31;}
td.xl67 , .xl68 { background : #ED7D31 ; font-style:italic }
@media print { .xl65 { color: red } }
/* .xl66 {color:#000000} */-->`;
        const { sheet, paste } = pasting({});
        paste('A1', {
            html: table(
                '<tr><td class=xl65>2</td><td class=xl66>3</td><td class=xl67>4</td></tr>' +
                    '<tr><td style="text-decoration:underline line-through;font-size:12pt;text-align:right">5%</td>' +
                    '<td style="font-family:Arial;vertical-align:middle"><s>x</s></td></tr>',
                style,
            ),
        });
        expect(sheet().look(0, 0).bl).toBe(1);
        expect(sheet().look(0, 1).fc).toBe('#ed7d31');
        expect([sheet().look(0, 2).bg, sheet().look(0, 2).it]).toEqual(['#ed7d31', 1]);
        expect(sheet().look(1, 0)).toMatchObject({ un: 1, cl: 1, fs: 12, ht: 2, fa: '0%' });
        expect(sheet().value(1, 0)).toBe(0.05);
        expect(sheet().look(1, 1)).toMatchObject({ cl: 1, ff: 'Inter', vt: 0 });
    });

    test('a color the workbook could not store, a transparent fill and a forged rotation are left out', () => {
        const { sheet, paste, batches } = pasting({});
        const long = 'x'.repeat(300);
        paste('A1', {
            html: table(
                `<tr><td style="color:${long};background-color:rgba(0, 0, 0, 0)">a</td><td class=r>b</td></tr>`,
                `.r {mso-rotate:900; color:${long}}`,
            ),
        });
        expect(sheet().look(0, 0)).toEqual({});
        expect(sheet().look(0, 1)).toEqual({});
        expect(batches).toHaveLength(1);
    });

    test.each([
        ['1px solid', 1],
        ['2px solid', 8],
        ['3px solid', 13],
        ['.5pt solid', 1],
        ['1pt solid', 8],
        ['1.5pt solid', 13],
        ['1px dotted', 3],
        ['1px dashed', 4],
        ['2px dashed', 9],
        ['3px double', 7],
    ])('a %s border takes style %d, the one whose CSS a copy writes', (css, style) => {
        const { sheet, paste } = pasting({});
        paste('A1', { html: table(`<tr><td style="border-top:${css} #0000ff">B</td></tr>`) });
        expect(sheet().look(0, 0).bdt).toEqual({ style, color: '#0000ff' });
    });

    test("a span is a merge over every cell it spans, its text in its corner, and ends at the table's edge", () => {
        const { sheet, paste } = pasting({ cells: { D3: 'old' } });
        paste('B2', {
            html: table(
                '<tr><td rowspan=2 colspan=2 style="background:#ff0000">m</td><td rowspan=9>r</td></tr><tr></tr><tr><td>a</td><td>b</td><td>c</td></tr>',
            ),
        });
        expect([sheet().merge(2, 2), sheet().merge(1, 3), sheet().value(1, 1), sheet().value(3, 3)]).toEqual([
            [1, 1, 2, 2],
            [1, 3, 3, 3],
            'm',
            null,
        ]);
        expect([sheet().look(2, 2).bg, sheet().value(3, 1)]).toEqual(['#ff0000', 'a']);
    });

    test('a cell that would run into a span from the row above stops before it', () => {
        const { sheet, paste } = pasting({});
        paste('A1', { html: table('<tr><td>a</td><td rowspan=2>r</td></tr><tr><td colspan=3>w</td></tr>') });
        expect([sheet().value(1, 0), sheet().merge(1, 0), sheet().merge(1, 1)]).toEqual(['w', undefined, [0, 1, 1, 1]]);
    });

    test("a cell's own style wins over its class rule", () => {
        const { sheet, paste } = pasting({});
        paste('A1', { html: table('<tr><td class=c style="color:#00ff00">a</td></tr>', '.c {color:#ff0000}') });
        expect(sheet().look(0, 0).fc).toBe('#00ff00');
    });

    test("a row height lands where it differs from the row's, and a refused paste sets none", () => {
        const { ctx, sheet, paste } = pasting({ merges: ['B1:B2'] });
        paste('A1', { html: table(`<tr height=40><td>a</td></tr><tr height=${ctx.defaultrowlen}><td>b</td></tr>`) });
        expect([sheet().row(0), sheet().row(1)]).toEqual([{ size: 40, custom: 1 }, {}]);
        paste('A4', { html: table('<tr height=60><td>a</td><td>b</td></tr>') });
        paste('A2', { html: table('<tr height=60><td>a</td><td>b</td></tr>') });
        expect([sheet().row(3).size, sheet().row(1).size]).toEqual([60, undefined]);
    });

    test('takes the link away from a cell it lands on, as a paste with no link does', () => {
        const { sheet, paste } = pasting({ cells: { A1: { v: 'go', link } } });
        paste('A1', { html: table('<tr><td>new</td></tr>') });
        expect(sheet().content(0, 0)).toEqual({ v: 'new' });
    });

    test('is parsed into an inert document, so an image in it never loads', () => {
        const { sheet, paste } = pasting({});
        // happy-dom loads no image, so this reads what a browser would load one from: HTML on an element of the page,
        // attached or not.
        const written: string[] = [];
        const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
        if (!innerHTML) throw new Error('no innerHTML to watch');
        Object.defineProperty(Element.prototype, 'innerHTML', {
            ...innerHTML,
            set(this: Element, html: string) {
                if (this.ownerDocument === document) written.push(html);
                innerHTML.set?.call(this, html);
            },
        });
        try {
            paste('A1', { html: table('<tr><td><img src=x onerror="alert(1)">a</td></tr>') });
        } finally {
            Object.defineProperty(Element.prototype, 'innerHTML', innerHTML);
        }
        expect(written.filter((html) => html.includes('<img'))).toEqual([]);
        expect(sheet().value(0, 0)).toBe('a');
    });

    test('a first row narrower than the rows below keeps their columns, a span from above included', () => {
        const { sheet, paste } = pasting({});
        paste('A1', { html: table('<tr><td>Title</td></tr><tr><td>a</td><td>b</td><td>c</td></tr>') });
        expect([sheet().value(1, 1), sheet().value(1, 2)]).toEqual(['b', 'c']);
        paste('E1', { html: table('<tr><td rowspan=2>r</td></tr><tr><td>a</td><td>b</td></tr>') });
        expect([sheet().value(1, 5), sheet().value(1, 6)]).toEqual(['a', 'b']);
    });

    test("a row's height is at most the one the Row height dialog sets", () => {
        const { sheet, paste } = pasting({});
        paste('A1', { html: table('<tr height=99999999><td>a</td></tr><tr height=545><td>b</td></tr>') });
        expect([sheet().row(0).size, sheet().row(1).size]).toEqual([545, 545]);
    });

    test('the text of a script or a style in a cell is no text of the cell', () => {
        const { sheet, paste } = pasting({});
        paste('A1', { html: table('<tr><td><style>.x{color:red}</style><script>evil()</script>b</td></tr>') });
        expect(sheet().value(0, 0)).toBe('b');
    });

    test("a cell's text collapses white space as a page does, and a <br> is a line break", () => {
        const { sheet, paste } = pasting({});
        paste('A1', { html: table('<tr><td>  a \n\t  b  </td><td>one<br>two</td></tr>') });
        expect([sheet().value(0, 0), sheet().value(0, 1)]).toEqual(['a b', 'one\ntwo']);
    });

    test('a weight from 600 is bold, and an alignment the sheet has no name for lands at the bottom', () => {
        const { sheet, paste } = pasting({});
        paste('A1', {
            html: table('<tr><td style="font-weight:600">a</td><td style="vertical-align:baseline">b</td></tr>'),
        });
        expect([sheet().look(0, 0).bl, sheet().look(0, 1).vt]).toEqual([1, undefined]);
    });

    test('a <b>, <strong> or <th> is bold, an <i> or <em> italic and a <u> underlined, unless a style says otherwise', () => {
        const { sheet, paste } = pasting({});
        paste('A1', {
            html: table(
                '<tr><th>h</th><td><b>b</b></td><td>x <strong>s</strong></td><th style="font-weight:normal">n</th></tr>' +
                    '<tr><td><i>i</i></td><td><em>e</em></td><td><u>u</u></td><td>plain</td></tr>',
            ),
        });
        expect([0, 1, 2, 3].map((column) => sheet().look(0, column).bl)).toEqual([1, 1, 1, undefined]);
        const second = [0, 1, 2, 3].map((column) => sheet().look(1, column));
        expect(second.map(({ it, un }) => [it, un])).toEqual([
            [1, undefined],
            [1, undefined],
            [undefined, 1],
            [undefined, undefined],
        ]);
    });

    test('an at-rule that ends at its semicolon leaves the rule after it to be read', () => {
        const { sheet, paste } = pasting({});
        paste('A1', { html: table('<tr><td class=c>a</td></tr>', '@import url(x.css); .c {color:#ff0000}') });
        expect(sheet().look(0, 0).fc).toBe('#ff0000');
    });

    test('a cell takes away the look keys its own look leaves out, and a span empties the cells it covers', () => {
        const { sheet, paste } = pasting({ cells: { B1: 'old', A2: 'old' }, looks: [['A1', { bl: 1, it: 1 }]] });
        paste('A1', { html: table('<tr><td colspan=2 rowspan=2 style="font-style:italic">m</td></tr><tr></tr>') });
        expect([sheet().look(0, 0).bl, sheet().look(0, 0).it, sheet().value(0, 1), sheet().value(1, 0)]).toEqual([
            undefined,
            1,
            null,
            null,
        ]);
    });

    test('a span across a row the filter leaves out is no merge, and its cells past that row are emptied', () => {
        const { sheet, paste } = pasting({
            cells: { A2: 'kept', A3: 'old' },
            records: {
                filter: { f: { rect: [0, 0, 9, 0] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[1, 1]] } },
            },
        });
        paste('A1', { html: table('<tr><td rowspan=3>m</td></tr><tr></tr><tr></tr>') });
        expect([sheet().merge(0, 0), sheet().value(0, 0), sheet().value(1, 0), sheet().value(2, 0)]).toEqual([
            undefined,
            'm',
            'kept',
            null,
        ]);
    });

    test('a look worn only on a row the filter leaves out, or a row of no cells, writes nothing there', () => {
        const filtered: SheetSpec = {
            cells: { D2: 'kept' },
            records: {
                filter: { f: { rect: [0, 3, 9, 3] } },
                filterColumn: { c: { filter: 'f', column: 3, rows: [[1, 1]] } },
            },
        };
        const looks = pasting(filtered);
        looks.paste('D1', { html: table('<tr><td>a</td></tr><tr><td style="font-weight:700">b</td></tr>') });
        expect([looks.ctx.warning, looks.sheet().value(0, 3), looks.sheet().value(1, 3)]).toEqual([
            undefined,
            'a',
            'kept',
        ]);
        const empty = pasting(filtered);
        empty.paste('D1', { html: table('<tr></tr><tr><td>b</td></tr>') });
        expect([empty.ctx.warning, empty.sheet().value(1, 3)]).toEqual([undefined, 'kept']);
    });

    test('a table past the last row is refused', () => {
        const { ctx, paste, batches } = pasting({});
        paste('A1048576', { html: table('<tr><td>a</td></tr><tr><td>b</td></tr>') });
        expect([batches, ctx.warning]).toEqual([[], 'This edit would push cells past the last row or column.']);
    });

    test('a table past the last column is refused', () => {
        const { ctx, paste, batches } = pasting({});
        paste('XFD1', { html: table('<tr><td>a</td><td>b</td></tr>') });
        expect([batches, ctx.warning]).toEqual([[], 'This edit would push cells past the last row or column.']);
    });
});

describe('a paste of plain text', () => {
    test('lands tabs as columns and lines as rows, each cell read as typed, at the selection', () => {
        const { ctx, sheet, paste } = pasting({ looks: [['B2', { fa: '@' }]] });
        paste('B2', { text: '12\tnorth\n5%\t=B2*2\n"two\nlines"\t' });
        expect([sheet().value(1, 1), sheet().value(1, 2), sheet().value(2, 1)]).toEqual(['12', 'north', 0.05]);
        expect([sheet().formula(2, 2), sheet().value(3, 1)]).toEqual(['=B2*2', 'two\nlines']);
        expect(selected(ctx)).toEqual([
            [
                [1, 3],
                [1, 2],
            ],
        ]);
    });

    test('a short row leaves the cells past its end as they are', () => {
        const { sheet, paste } = pasting({ cells: { B2: 'keep' } });
        paste('A1', { text: 'a\tb\nc' });
        expect([sheet().value(1, 0), sheet().value(1, 1)]).toEqual(['c', 'keep']);
    });

    test('replaces a merge it covers whole, skips a row the filter leaves out, and is refused over part of one', () => {
        const { ctx, sheet, paste, batches } = pasting({
            cells: { A2: 'kept' },
            merges: ['B1:C1', 'E1:E2'],
            records: {
                filter: { f: { rect: [0, 0, 9, 0] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[1, 1]] } },
            },
        });
        paste('A1', { text: 'a\tb\tc\nx\ty\tz' });
        expect([sheet().merge(0, 1), sheet().value(0, 2), sheet().value(1, 0)]).toEqual([undefined, 'c', 'kept']);
        paste('E1', { text: 'a' });
        expect([batches.length, ctx.warning]).toEqual([1, 'This edit would cut merged cells in two.']);
    });

    test('each text is read as typed into its cell: one batch gives, keeps and clears the number formats', () => {
        const { sheet, paste, batches } = pasting({
            cells: { A3: 46026 },
            looks: [
                ['A2', { fa: '0.00' }],
                ['A3', { fa: 'dd/MM/yyyy' }],
            ],
        });
        paste('A1', { text: '€5\n€5\n5\n(€1,234.50)\n=DATE(2026,1,5)' });
        expect([0, 1, 2, 3, 4].map((row) => sheet().display(row, 0))).toEqual([
            '€5.00',
            '5.00',
            '5',
            '-€1,234.50',
            '05/01/2026',
        ]);
        expect(batches).toHaveLength(1);
    });

    test('a text past the bound of a batch is refused before it is read', () => {
        const { ctx, paste, batches } = pasting({});
        paste('A1', { text: '1\t'.repeat(8 * 1024 * 1024 + 1) });
        expect([batches, ctx.warning]).toEqual([[], 'This edit is too large.']);
    });

    test('a text of more cells than a batch can list is refused before a cell is typed', () => {
        const { ctx, paste, batches } = pasting({});
        // 1,600 rows of 1,000 empty cells: under the bound as text, past it as cells, each at least `[0,0,null],`.
        const text = `${'\t'.repeat(999)}\n`.repeat(1_600);
        const typing = spyOn(typingModule, 'typedCells');
        paste('A1', { text });
        expect([batches, ctx.warning, typing.mock.calls.length]).toEqual([[], 'This edit is too large.', 0]);
        typing.mockRestore();
    });

    test('a text of cells the batch can list lands, though it would not at forty characters a cell', () => {
        const { sheet, paste, batches } = pasting({});
        // 420,000 cells: under the bound at the fewest characters a cell takes, past it at forty.
        paste('A1', { text: '1\n'.repeat(420_000) });
        expect([batches.length, sheet().value(419_999, 0)]).toEqual([1, 1]);
    });

    test('an image file goes to the host, and a paste into several ranges does nothing', () => {
        const grid = pasting({});
        const file = new File(['x'], 'a.png', { type: 'image/png' });
        const taken: File[] = [];
        select(grid.ctx, 'A1');
        pasteCells(grid.ctx, grid.apply, grid.derive, { getData: () => '', files: [file] }, false, (image) =>
            taken.push(image),
        );
        expect(taken).toEqual([file]);
        select(grid.ctx, 'A1', 'C1');
        pasteCells(grid.ctx, grid.apply, grid.derive, { getData: () => 'x', files: [] }, false);
        expect(grid.batches).toEqual([]);
    });
});
