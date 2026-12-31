// The writers of what cells hold in the editor's terms: Delete and Clear, a tick box, a drag of cells, Autosum, Split
// text and Replace. Each batch is read as the wire reads it and landed on the workbook the context reads.

import { describe, expect, test } from 'bun:test';
import { dateSerial, GRID_ROWS, parseA1Range } from '@workspace/formula/text';
import { SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { Context } from '../../../state/context';
import { onCellsMoveEnd } from '../../../state/modules/move-cells';
import { normalizeSelection } from '../../../state/modules/selection';
import type { GlobalCache } from '../../../state/types';
import { autosum, clearCells, moveCells, replaceCells, splitText, toggleTickBox } from '../../../state/writers/cells';
import { typeCell } from '../../../state/writers/typing';
import { gridElements } from '../factories/grid-dom';
import { tickBox } from '../factories/validations';
import { writerGrid } from '../factories/writer-grid';

installHappyDom();

// Selects the A1 ranges, the focus on the first one's corner.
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

const link = { type: 'webpage', address: 'https://eigen.is' } as const;
const opts = { matchCase: false, wholeWord: false, regex: false };

describe('clearCells', () => {
    test('a selected image is deleted and the cells under the selection keep their values', () => {
        const image = { index: 'a0', mediaName: 'cat.png', x: 20, y: 30, width: 200, height: 100 };
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: 5 }, records: { image: { i1: image } } });
        select(ctx, 'A1');
        ctx.activeObject = { kind: 'image', id: 'i1' };
        clearCells(ctx, apply);
        expect([sheet().records('image').get('i1'), sheet().content(0, 0)?.v, ctx.activeObject]).toEqual([
            undefined,
            5,
            undefined,
        ]);
    });

    test('a bold red value keeps its bold, color, fill and number format and loses its value', () => {
        const look = { bl: 1, fc: '#ff0000', bg: '#00ff00', fa: '0.00' } as const;
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: 5 }, looks: [['A1', look]] });
        select(ctx, 'A1');
        clearCells(ctx, apply);
        expect(sheet().content(0, 0)).toBeNull();
        expect(sheet().look(0, 0)).toEqual(look);
    });

    test('a formula goes with its value, and a rich cell with its runs', () => {
        const { ctx, apply, sheet } = writerGrid({
            cells: { A1: '=1+1', A2: { s: [{ v: 'a', bl: 1 }, { v: 'b' }] } },
            looks: [['A2', { it: 1 }]],
        });
        select(ctx, 'A1:A2');
        clearCells(ctx, apply);
        expect([sheet().content(0, 0), sheet().content(1, 0), sheet().look(1, 0)]).toEqual([null, null, { it: 1 }]);
    });

    test("a link goes with the link's look, and the cell's other format stays", () => {
        const { ctx, apply, sheet } = writerGrid({
            cells: { A1: { v: 'go', link } },
            looks: [['A1', { fc: '#0000ff', un: 1, bl: 1 }]],
        });
        select(ctx, 'A1');
        clearCells(ctx, apply);
        expect(sheet().links([0, 0, 0, 0])).toEqual([]);
        expect(sheet().look(0, 0)).toEqual({ bl: 1 });
    });

    test('a comment stays on its cell', () => {
        const { ctx, apply, sheet } = writerGrid({
            cells: { B2: 'x' },
            records: { comment: { c1: { row: 1, column: 1 } } },
        });
        select(ctx, 'A1:C3');
        clearCells(ctx, apply);
        expect([sheet().content(1, 1), sheet().comments(1, 1)]).toEqual([null, ['c1']]);
    });

    test('a selection of formatted empty cells writes nothing', () => {
        const { ctx, apply, batches } = writerGrid({ cells: { D9: 1 }, looks: [['A1:B2', { bl: 1 }]] });
        select(ctx, 'A1:B2');
        clearCells(ctx, apply);
        expect(batches).toEqual([]);
    });

    // As in Excel and Google Sheets: a row the filter leaves out keeps what it holds, a row hidden by hand does not.
    test('every selected range empties but the rows the filter leaves out', () => {
        const { ctx, apply, sheet } = writerGrid({
            cells: { A1: 1, A2: 2, A3: 3, A4: 4, C1: 'c' },
            rows: [[[1, 1], { hidden: 1 }]],
            records: {
                filter: { f: { rect: [0, 0, 9, 0] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[2, 2]] } },
            },
        });
        select(ctx, 'A1:A4', 'C1');
        clearCells(ctx, apply);
        expect([0, 1, 2, 3].map((row) => sheet().value(row, 0))).toEqual([null, null, 3, null]);
        expect(sheet().value(0, 2)).toBeNull();
    });

    test('a selection that holds part of a merge is refused', () => {
        const { ctx, apply, batches, sheet } = writerGrid({ cells: { A1: 1 }, merges: ['A1:B2'] });
        select(ctx, 'A1:A2');
        clearCells(ctx, apply);
        expect([batches, sheet().value(0, 0)]).toEqual([[], 1]);
        expect(ctx.warning).toBe('This edit would cut merged cells in two.');
    });
});

describe('toggleTickBox', () => {
    const rule = (checked: string, unchecked: string) => ({
        validation: { v: { ranges: [[0, 0, 2, 0] as const], order: 'a0', rule: tickBox(checked, unchecked) } },
    });

    test("a box takes the rule's other value, and a cell its formula computes is no box to tick", () => {
        const { ctx, apply, sheet } = writerGrid({
            cells: { A1: true, A2: 'yes', A3: '=TRUE()' },
            records: rule('TRUE', 'FALSE'),
        });
        expect(toggleTickBox(ctx, apply, 0, 0)).toBe(true);
        expect(sheet().value(0, 0)).toBe(false);
        toggleTickBox(ctx, apply, 0, 0);
        expect(sheet().value(0, 0)).toBe(true);
        expect([toggleTickBox(ctx, apply, 1, 0), toggleTickBox(ctx, apply, 2, 0)]).toEqual([false, false]);
    });

    test('custom values are written as the rule names them', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: 'on' }, records: rule('on', 'off') });
        toggleTickBox(ctx, apply, 0, 0);
        expect(sheet().value(0, 0)).toBe('off');
    });
});

describe('moveCells', () => {
    test('a block moves with its looks and links, and the formulas that read it follow', () => {
        const { ctx, apply, sheet, batches } = writerGrid({
            cells: { A1: 2, A2: { v: 'go', link }, C1: '=A1*10' },
            looks: [['A1', { bl: 1, bdt: { style: 1, color: '#000000' } }]],
        });
        expect(moveCells(ctx, apply, 's1', [0, 0, 1, 0], 4, 1)).toBe(true);
        expect(batches).toEqual([
            [{ kind: 'move', sheet: 's1', from: [0, 0, 1, 0], toSheet: 's1', toRow: 4, toColumn: 1 }],
        ]);
        expect([sheet().value(0, 0), sheet().value(4, 1), sheet().look(4, 1).bl]).toEqual([null, 2, 1]);
        expect(sheet().look(0, 0)).toEqual({});
        expect(sheet().links([5, 1, 5, 1])).toEqual([{ row: 5, column: 1, link }]);
        expect([sheet().formula(0, 2), sheet().value(0, 2)]).toEqual(['=B5*10', 20]);
    });

    test('a block that cuts a merge, or meets a row the filter leaves out, on either side, is refused', () => {
        const filter = {
            filter: { f: { rect: [0, 3, 9, 3] as const } },
            filterColumn: { c: { filter: 'f', column: 3, rows: [[6, 6] as const] } },
        };
        const { ctx, apply, batches } = writerGrid({ cells: { A1: 1 }, merges: ['B3:C3'], records: filter });
        expect(moveCells(ctx, apply, 's1', [0, 0, 0, 1], 2, 0)).toBe(false);
        expect(moveCells(ctx, apply, 's1', [2, 1, 2, 1], 0, 0)).toBe(false);
        expect(ctx.warning).toBe('This edit would cut merged cells in two.');
        expect(moveCells(ctx, apply, 's1', [0, 0, 0, 0], 6, 0)).toBe(false);
        expect(moveCells(ctx, apply, 's1', [5, 0, 7, 0], 0, 5)).toBe(false);
        expect(ctx.warning).toBe('Cells in rows a filter hides cannot be moved. Clear the filter first.');
        expect(batches).toEqual([]);
    });

    test('a block that would pass the last row or column is refused, with the reason', () => {
        const { ctx, apply, batches } = writerGrid({ cells: { A1: 1, A2: 2 } });
        expect(moveCells(ctx, apply, 's1', [0, 0, 1, 0], 1_048_575, 0)).toBe(false);
        expect(moveCells(ctx, apply, 's1', [0, 0, 0, 1], 0, 16_383)).toBe(false);
        expect([batches, ctx.warning]).toEqual([[], 'This edit would push cells past the last row or column.']);
        expect(moveCells(ctx, apply, 's1', [0, 0, 1, 0], 1_048_574, 16_383)).toBe(true);
    });

    test('a drag drops the selection where it lands, the focus on the cell it held', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: 1, A2: 2 } });
        select(ctx, 'A1:C3');
        // Neither the first nor the last of the range, as a Shift press on a header can leave it.
        ctx.selections = ctx.selections?.map((held) => ({ ...held, row_focus: 1, column_focus: 1 }));
        const { container, scrollEl } = gridElements();
        ctx.cellSelectMoving = true;
        ctx.cellSelectMoveIndex = [0, 0];
        const cache: GlobalCache = {
            scrollLeft: 0,
            scrollTop: 0,
            scrollListeners: new Set(),
            linkCardHeld: { current: false },
        };
        // The pointer is a few pixels into C3.
        const at = {
            clientX: SHEET_ROW_HEADER_WIDTH + ctx.visibledatacolumn[1] + 5,
            clientY: SHEET_COLUMN_HEADER_HEIGHT + ctx.visibledatarow[1] + 5,
        } as MouseEvent;
        onCellsMoveEnd(ctx, apply, cache, at, scrollEl, container);
        expect([sheet().value(2, 2), sheet().value(3, 2), sheet().value(0, 0)]).toEqual([1, 2, null]);
        expect(ctx.selections?.at(-1)).toMatchObject({ row: [2, 4], column: [2, 4], row_focus: 3, column_focus: 3 });
    });
});

describe('autosum', () => {
    // Autosum over the selected ranges of a sheet of these cells, in an editor and a bar of its own.
    function sumOver(cells: Record<string, number | string>, ...ranges: string[]) {
        const grid = writerGrid({ cells });
        select(grid.ctx, ...ranges);
        const input = document.createElement('div');
        const bar = document.createElement('div');
        Object.assign(grid.ctx.getRefs().cellInput, { current: input });
        Object.assign(grid.ctx.getRefs().fxInput, { current: bar });
        autosum(grid.ctx, grid.apply, 'sum');
        return { ...grid, input, bar, f: (r: number, c: number) => grid.sheet().formula(r, c) };
    }

    test('a column of numbers sums below it, and a row past its end', () => {
        expect(sumOver({ A1: 1, A2: 2 }, 'A1:A2').f(2, 0)).toBe('=SUM(A1:A2)');
        expect(sumOver({ A1: 1, B1: 2 }, 'A1:B1').f(0, 2)).toBe('=SUM(A1:B1)');
    });

    test('the sum goes on to the first free cell', () => {
        const { f } = sumOver({ A1: 1, A2: 2, A3: 9 }, 'A1:A2');
        expect([f(2, 0), f(3, 0)]).toEqual([null, '=SUM(A1:A2)']);
    });

    test('a column that reaches the last row has no cell for its sum', () => {
        const { batches } = sumOver({ A1048575: 1, A1048576: 2 }, 'A1048575:A1048576');
        expect(batches).toEqual([]);
    });

    test('a blank row sums each column above it, and a blank column each row to its left', () => {
        const row = sumOver({ A1: 1, B1: 2 }, 'A2:B2');
        expect([row.f(1, 0), row.f(1, 1)]).toEqual(['=SUM(A1)', '=SUM(B1)']);
        const column = sumOver({ A1: 1, A2: 2 }, 'B1:B2');
        expect([column.f(0, 1), column.f(1, 1)]).toEqual(['=SUM(A1)', '=SUM(A2)']);
    });

    test('a blank row is summed whole with the active cell in its middle', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: 1, B1: 2 } });
        select(ctx, 'A2:D2');
        ctx.selections = ctx.selections?.map((held) => ({ ...held, column_focus: 2 }));
        autosum(ctx, apply, 'sum');
        expect([sheet().formula(1, 0), sheet().formula(1, 1)]).toEqual(['=SUM(A1)', '=SUM(B1)']);
    });

    test('a block sums its rows and its columns, in one batch', () => {
        const { f, batches } = sumOver({ A1: 1, B1: 2, A2: 3, B2: 4 }, 'A1:B2');
        expect([f(0, 2), f(1, 2), f(2, 0), f(2, 1)]).toEqual([
            '=SUM(A1:B1)',
            '=SUM(A2:B2)',
            '=SUM(A1:A2)',
            '=SUM(B1:B2)',
        ]);
        expect(batches).toHaveLength(1);
    });

    test('a sum wears the format of what it sums', () => {
        const { ctx, apply, sheet, batches } = writerGrid({
            cells: { A1: 5, B1: 0.5, A2: 7, B2: 0.25 },
            looks: [
                ['A1:A2', { fa: '€#,##0.00' }],
                ['B1:B2', { fa: '0%' }],
            ],
        });
        select(ctx, 'A1:B2');
        autosum(ctx, apply, 'sum');
        expect([sheet().display(2, 0), sheet().display(2, 1)]).toEqual(['€12.00', '75%']);
        expect(batches).toHaveLength(1);
    });

    test('a merge opens on one sum at its first cell, as one cell does', () => {
        const { ctx, apply, batches } = writerGrid({ cells: { B1: 1, C1: 2 }, merges: ['B2:C3'] });
        ctx.selections = [{ row: [1, 2], column: [1, 2], row_focus: 2, column_focus: 2 }];
        const input = document.createElement('div');
        Object.assign(ctx.getRefs().cellInput, { current: input });
        autosum(ctx, apply, 'sum');
        expect([ctx.editingCellPosition, input.textContent, batches]).toEqual([[1, 1], '=SUM(B1)', []]);
    });

    test('a blank row with a merge in it writes no sum under the merge', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: 1, B1: 2, C1: 3 }, merges: ['B2:C2'] });
        select(ctx, 'A2:C2');
        autosum(ctx, apply, 'sum');
        expect([0, 1, 2].map((column) => sheet().formula(1, column))).toEqual(['=SUM(A1)', '=SUM(B1)', null]);
    });

    test('a sum lands past a merge that reaches under the numbers, not in the cell it covers', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { B1: 1, B2: 2 }, merges: ['A3:B4'] });
        select(ctx, 'B1:B2');
        autosum(ctx, apply, 'sum');
        expect([2, 3, 4].map((row) => sheet().formula(row, 1))).toEqual([null, null, '=SUM(B1:B2)']);
    });

    test('a blank column with nothing to sum opens at the merge its active cell lies in', () => {
        const { ctx, apply } = writerGrid({ merges: ['B3:B4'] });
        Object.assign(ctx.getRefs().cellInput, { current: document.createElement('div') });
        ctx.selections = [{ row: [1, 3], column: [1, 1], row_focus: 3, column_focus: 1 }];
        autosum(ctx, apply, 'sum');
        expect(ctx.editingCellPosition).toEqual([2, 1]);
    });

    test('a text stops the walk back for numbers', () => {
        expect(sumOver({ B1: 5, B2: 'x', B3: 1, B4: 2 }, 'B5').input.textContent).toBe('=SUM(B3:B4)');
    });

    test('one cell under numbers opens on their sum, in the cell and the bar, and writes nothing', () => {
        const { ctx, input, bar, batches } = sumOver({ B1: 1, B2: 2 }, 'B3');
        expect(ctx.editingCellPosition).toEqual([2, 1]);
        expect(input.textContent).toBe('=SUM(B1:B2)');
        expect(bar.textContent).toBe('=SUM(B1:B2)');
        expect(batches).toEqual([]);
    });

    test('the walk back for numbers passes up to 40 blanks, and a date is no number to sum', () => {
        expect(sumOver({ B1: 5 }, 'B42').input.textContent).toBe('=SUM(B1:B41)');
        expect(sumOver({ B1: 5 }, 'B43').input.textContent).toBe('=SUM()');
        const dated = writerGrid({ cells: { B1: 45_000, B2: 3 }, looks: [['B1', { fa: 'yyyy-mm-dd' }]] });
        select(dated.ctx, 'B3:C3');
        autosum(dated.ctx, dated.apply, 'sum');
        expect(dated.sheet().formula(2, 1)).toBe('=SUM(B2)');
    });

    test('one cell beside numbers sums them, and one with none opens an empty call', () => {
        expect(sumOver({ A2: 1, B2: 2 }, 'C2').input.textContent).toBe('=SUM(A2:B2)');
        expect(sumOver({ A1: 1, B2: 2 }, 'B3').input.textContent).toBe('=SUM(B2)');
        expect(sumOver({}, 'C3').input.textContent).toBe('=SUM()');
    });
});

describe('a typed text', () => {
    test('past the bound of one cell is refused, with the reason, by every writer that types', () => {
        const { ctx, apply, batches } = writerGrid({ cells: { A1: 'x' } });
        expect(typeCell(ctx, apply, 0, 0, 'y'.repeat(131_073))).toBe(false);
        replaceCells(ctx, apply, [{ sheetId: 's1', r: 0, c: 0 }], 'x', 'z'.repeat(131_073), opts, false);
        expect([batches, ctx.warning]).toEqual([[], 'This text is too long.']);
    });
});

describe('splitText', () => {
    test("each row's pieces are written across, read as typed, a short row's rest emptied", () => {
        const { ctx, apply, sheet, batches } = writerGrid({ cells: { A1: 'a,1,5%', A2: 'b', B2: 'old', C2: 'old' } });
        select(ctx, 'A1:A3');
        splitText(ctx, apply, ',', 3);
        expect([0, 1, 2].map((column) => sheet().value(0, column))).toEqual(['a', 1, 0.05]);
        expect(sheet().look(0, 2).fa).toBe('0%');
        expect([0, 1, 2].map((column) => sheet().value(1, column))).toEqual(['b', null, null]);
        expect(batches).toHaveLength(1);
    });

    test('a piece that starts with an apostrophe keeps it, also in a cell in the text format', () => {
        const { ctx, apply, sheet } = writerGrid({
            cells: { A1: "'t Hart,'s-Hertogenbosch,'t Gooi" },
            looks: [['C1', { fa: '@' }]],
        });
        select(ctx, 'A1');
        splitText(ctx, apply, ',', 3);
        expect([0, 1, 2].map((column) => sheet().value(0, column))).toEqual(["'t Hart", "'s-Hertogenbosch", "'t Gooi"]);
    });

    test('a row whose cell is empty, or that the filter leaves out, is left as it is', () => {
        const { ctx, apply, sheet } = writerGrid({
            cells: { A1: 'a b', B2: 'keep', A3: 'c d' },
            records: {
                filter: { f: { rect: [0, 0, 9, 0] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[2, 2]] } },
            },
        });
        select(ctx, 'A1:A3');
        splitText(ctx, apply, '\\s', 2);
        expect([sheet().value(0, 1), sheet().value(1, 1), sheet().value(2, 0), sheet().value(2, 1)]).toEqual([
            'b',
            'keep',
            'c d',
            null,
        ]);
    });

    test('a row hidden by hand is split', () => {
        const { ctx, apply, sheet } = writerGrid({
            cells: { A1: 'a,b', A2: 'c,d' },
            rows: [[[1, 1], { hidden: 1 }]],
        });
        select(ctx, 'A1:A2');
        splitText(ctx, apply, ',', 2);
        expect([sheet().value(1, 0), sheet().value(1, 1)]).toEqual(['c', 'd']);
    });

    // A peer can edit the cells while the dialog asks whether to replace data.
    test('a row of more pieces than the width refuses the whole split, with the reason', () => {
        const { ctx, apply, batches } = writerGrid({ cells: { A1: 'a,b', A2: 'c,d,e' } });
        select(ctx, 'A1:A2');
        splitText(ctx, apply, ',', 2);
        expect([batches, ctx.warning]).toEqual([[], 'These cells changed, so nothing was split. Try again.']);
    });

    test('pieces that would pass the last column are refused, with the reason', () => {
        const { ctx, apply, batches } = writerGrid({ cells: { XFC1: 'a,b' } });
        select(ctx, 'XFC1');
        splitText(ctx, apply, ',', 3);
        expect([batches, ctx.warning]).toEqual([[], 'This edit would push cells past the last row or column.']);
        splitText(ctx, apply, ',', 2);
        expect(batches).toHaveLength(1);
    });

    // A1:E1 lies over the title and the value under D1 stays; a merge that starts in the pieces goes too.
    test('a merge that reaches past the pieces comes apart whole and keeps its text', () => {
        const { ctx, apply, sheet, batches } = writerGrid({
            cells: { A1: 'Title', D1: 'under', A2: 'a,b', A3: 'c,d' },
            merges: ['A1:E1', 'B3:C3'],
        });
        select(ctx, 'A1:A3');
        splitText(ctx, apply, ',', 2);
        expect(sheet().mergesIn(WHOLE_GRID)).toEqual([]);
        expect([0, 1, 3].map((column) => sheet().value(0, column))).toEqual(['Title', null, 'under']);
        expect([1, 2].map((row) => [sheet().value(row, 0), sheet().value(row, 1)])).toEqual([
            ['a', 'b'],
            ['c', 'd'],
        ]);
        expect([batches.length, ctx.warning]).toEqual([1, undefined]);
    });

    test('a merged cell comes apart for its pieces, in one step', () => {
        const { ctx, apply, sheet, batches } = writerGrid({ cells: { A1: 'Ada,Lovelace' }, merges: ['A1:B1'] });
        select(ctx, 'A1');
        splitText(ctx, apply, ',', 2);
        expect(sheet().mergesIn(WHOLE_GRID)).toEqual([]);
        expect([sheet().value(0, 0), sheet().value(0, 1)]).toEqual(['Ada', 'Lovelace']);
        expect([batches.length, ctx.warning]).toEqual([1, undefined]);
    });

    test('a merged title without the separator comes apart too and keeps its text', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: 'Title', A2: 'a,b,c' }, merges: ['A1:C1'] });
        select(ctx, 'A1:C2');
        splitText(ctx, apply, ',', 3);
        expect(sheet().mergesIn(WHOLE_GRID)).toEqual([]);
        expect([0, 1, 2].map((column) => sheet().value(0, column))).toEqual(['Title', null, null]);
        expect([0, 1, 2].map((column) => sheet().value(1, column))).toEqual(['a', 'b', 'c']);
    });

    test('a merge that lies on no row that is split stays, also where it reaches past the pieces', () => {
        const { ctx, apply, sheet } = writerGrid({
            cells: { A1: 'a,b', A2: 'c,d', B3: 'beside a blank' },
            merges: ['A2:B2', 'B3:C3', 'A900000:B900000'],
            records: {
                filter: { f: { rect: [0, 0, 9, 0] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[1, 1]] } },
            },
        });
        select(ctx, `A1:A${GRID_ROWS}`);
        splitText(ctx, apply, ',', 2);
        expect([sheet().value(0, 1), sheet().value(1, 0), ctx.warning]).toEqual(['b', 'c,d', undefined]);
        expect(sheet().mergesIn(WHOLE_GRID)).toEqual([
            [1, 0, 1, 1],
            [2, 1, 2, 2],
            [899_999, 0, 899_999, 1],
        ]);
    });

    test('a merge over a row that is split and rows that are not goes whole', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A2: 'a,b', B1: 'keep' }, merges: ['B1:B3'] });
        select(ctx, 'A1:A3');
        splitText(ctx, apply, ',', 2);
        expect(sheet().mergesIn(WHOLE_GRID)).toEqual([]);
        expect([sheet().value(0, 1), sheet().value(1, 1)]).toEqual(['keep', 'b']);
    });

    test.each([
        ['a long number, at a point it does not hold', 123456789012, 'General', '\\.', [123456789012, null]],
        ['a long number, at the E it is shown with', 123456789012, 'General', 'E', [123456789012, null]],
        ['a very long number', 1e21, 'General', 'E', [1e21, null]],
        ['a very small number', 1.5e-10, 'General', 'E', [1.5e-10, null]],
        ['a number with float noise', 0.1 + 0.2, 'General', '\\.', [0, 3]],
        ['a number with decimals', 1.5, 'General', '\\.', [1, 5]],
        ['more decimals than the cell shows', 12.3456789012, 'General', '\\.', [12, 3456789012]],
        ['an amount, as shown', 1234.5, '#,##0.00', ',', [1, 234.5]],
        ['a date, as shown', dateSerial(2024, 6, 15), 'yyyy-MM-dd', '-', [2024, 6]],
    ])('a number is cut by its digits, not by a short form: %s', (_, value, fa, pattern, held) => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: value }, looks: [['A1', { fa }]] });
        select(ctx, 'A1');
        splitText(ctx, apply, pattern, 3);
        expect([sheet().value(0, 0), sheet().value(0, 1)]).toEqual(held);
    });

    test("a formula's long result is cut by its digits too", () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: '=123456789012*1' } });
        select(ctx, 'A1');
        splitText(ctx, apply, '\\.', 2);
        expect(sheet().formula(0, 0)).toBe('=123456789012*1');
    });

    test('a cell without the separator keeps its exact number, or its formula', () => {
        const { ctx, apply, sheet } = writerGrid({
            cells: { A1: 123456789012, A2: 12.3456, A3: '=1/3' },
            looks: [['A2', { fa: '0.00' }]],
        });
        select(ctx, 'A1:A3');
        splitText(ctx, apply, ',', 2);
        expect([sheet().value(0, 0), sheet().value(1, 0), sheet().formula(2, 0)]).toEqual([
            123456789012,
            12.3456,
            '=1/3',
        ]);
    });
});

describe('replaceCells', () => {
    test('rewrites every occurrence in every matching cell across tabs, in one batch, and answers the count', () => {
        const { ctx, apply, sheet, batches } = writerGrid(
            { cells: { A1: 'cat cat', A2: 'dog' } },
            { cells: { B1: 'Cat' } },
        );
        const cells = [
            { sheetId: 's1', r: 0, c: 0 },
            { sheetId: 's2', r: 0, c: 1 },
        ];
        expect(replaceCells(ctx, apply, cells, 'cat', 'cow', opts, false)).toBe(2);
        expect([sheet().value(0, 0), sheet('s2').value(0, 1), sheet().value(1, 0)]).toEqual(['cow cow', 'cow', 'dog']);
        expect(batches).toHaveLength(1);
    });

    test('answers every cell it rewrote on one sheet', () => {
        const { ctx, apply } = writerGrid({ cells: { A1: 'cat', A2: 'cat', A3: 'cat' } });
        const cells = [0, 1, 2].map((r) => ({ sheetId: 's1', r, c: 0 }));
        expect(replaceCells(ctx, apply, cells, 'cat', 'cow', opts, false)).toBe(3);
    });

    test('keeps the case of each match where asked, and a $& as it is', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: 'Cat cat', A2: 'cat' } });
        replaceCells(ctx, apply, [{ sheetId: 's1', r: 0, c: 0 }], 'cat', 'dog', opts, true);
        replaceCells(ctx, apply, [{ sheetId: 's1', r: 1, c: 0 }], 'cat', '$&', opts, false);
        expect([sheet().value(0, 0), sheet().value(1, 0)]).toEqual(['Dog dog', '$&']);
    });

    test('a replaced number is read as typed, a formula is left alone, and a cell that no longer matches too', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: 'x12', A2: '="x"&1', A3: 'y' } });
        const cells = [0, 1, 2].map((r) => ({ sheetId: 's1', r, c: 0 }));
        expect(replaceCells(ctx, apply, cells, 'x', '', opts, false)).toBe(1);
        expect([sheet().value(0, 0), sheet().formula(1, 0), sheet().value(2, 0)]).toEqual([12, '="x"&1', 'y']);
    });

    // The one cell of a grid that shows `value` in `fa`, with every `query` in it replaced.
    const replaceIn = (value: string | number | boolean, fa: string, query: string, replacement: string) => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: value }, looks: [['A1', { fa }]] });
        const count = replaceCells(ctx, apply, [{ sheetId: 's1', r: 0, c: 0 }], query, replacement, opts, false);
        return [count, sheet().value(0, 0), sheet().display(0, 0)];
    };
    const thisYear = new Date().getFullYear();
    const juneFifteenth = (year: number) => dateSerial(year, 6, 15);

    test.each([
        ['a day before its month', juneFifteenth(2024), 'dd/MM/yyyy', '2024', '15/06/2024'],
        ['a date of another year, without it', juneFifteenth(thisYear - 1), 'd MMM', '15', '15 Jun'],
        ['a date without its time', juneFifteenth(2024) + 0.5, 'yyyy-MM-dd', '2024', '2024-06-15'],
        ['a time without its seconds', 9.5 / 24 + 5 / 86_400, 'HH:mm', '30', '09:30'],
        ['a percent without its decimals', 0.12345, '0%', '2', '12%'],
        ['more digits than a number is read with', 1234567890123456, '0', '9', '1234567890123460'],
        ['the same below zero', -1234567890123456, '0', '9', '-1234567890123460'],
        ['a number written with an exponent', 1e21, 'General', '1', '1E+21'],
        ['a number its 15 digits round up', 999999999999999.5, 'General', '1', '1E+15'],
    ])('a number whose text shows less than it holds is left alone: %s', (_, value, fa, query, shown) => {
        expect(replaceIn(value, fa, query, '7')).toEqual([0, value, shown]);
    });

    test('a number left alone is told, beside the cells that are replaced', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: 0.12345, A2: 'v2' }, looks: [['A1', { fa: '0%' }]] });
        const cells = [0, 1].map((r) => ({ sheetId: 's1', r, c: 0 }));
        expect(replaceCells(ctx, apply, cells, '2', '3', opts, false)).toBe(1);
        expect([sheet().value(0, 0), sheet().value(1, 0), ctx.warning]).toEqual([
            0.12345,
            'v3',
            "Some dates and numbers can't be replaced. Edit them in the cell.",
        ]);
    });

    test.each([
        ['yyyy-MM-dd', juneFifteenth(2024), '2024', '2025', juneFifteenth(2025), '2025-06-15'],
        ['d MMM yyyy', juneFifteenth(2024), '15', '16', juneFifteenth(2024) + 1, '16 Jun 2024'],
        ['d MMM', juneFifteenth(thisYear), '15', '16', juneFifteenth(thisYear) + 1, '16 Jun'],
        ['HH:mm', 9.5 / 24, '30', '45', 9.75 / 24, '09:45'],
        // A fill adds up steps, so its times carry float noise past 15 digits.
        ['HH:mm', 0.3819444444444446, '10', '15', 9.25 / 24, '09:15'],
        ['0%', 0.12, '2', '3', 0.13, '13%'],
        ['0%', 1 - 0.93, '7', '8', 0.08, '8%'],
        ['£#,##0.00', 1234.5678, '4', '9', 1239.5678, '£1,239.57'],
        ['General', 0.1 + 0.2, '3', '4', 0.4, '0.4'],
        ['General', 434.99999999999994, '435', '436', 436, '436'],
        ['General', 1.5e-7, '15', '25', 2.5e-7, '0.00000025'],
        ['@', '2024', '4', '5', '2025', '2025'],
        ['General', true, 'TRUE', 'FALSE', false, 'FALSE'],
    ])('a value whose text is all of it stays its kind: %p, %p', (fa, value, query, replacement, held, shown) => {
        expect(replaceIn(value, fa, query, replacement)).toEqual([1, held, shown]);
    });

    test.each([
        [
            'an apostrophe of its own',
            { v: "'s-Hertogenbosch Noord" },
            'General',
            'Noord',
            'Zuid',
            "'s-Hertogenbosch Zuid",
        ],
        ['a text typed behind a quote', { v: '007', qp: 1 }, 'General', '7', '8', '008'],
        ['the text format', { v: "'t Hart" }, '@', 'Hart', 'Gooi', "'t Gooi"],
        ['a plain text that becomes a number', { v: 'abc' }, 'General', 'abc', '5', 5],
        ['a plain text that becomes a formula', { v: 'abc' }, 'General', 'abc', '=1+1', 2],
        ['a text that would read as a number', { v: '007' }, 'General', '7', '8', '008'],
        ['a text that would read as a date', { v: '2024-06-15' }, 'General', '15', '16', '2024-06-16'],
        ['a text that would read as a formula', { v: '=1+1' }, 'General', '1', '2', '=2+2'],
        ['a text that would read as an error', { v: '#N/A' }, 'General', 'N/A', 'REF!', '#REF!'],
        ['a quoted text replaced by nothing', { v: '007', qp: 1 }, 'General', '007', '', null],
    ] as const)(
        'a replaced text stays a text where it was held as one: %s',
        (_, cell, fa, query, replacement, held) => {
            const { ctx, apply, sheet } = writerGrid({ cells: { A1: cell }, looks: [['A1', { fa }]] });
            replaceCells(ctx, apply, [{ sheetId: 's1', r: 0, c: 0 }], query, replacement, opts, false);
            expect([sheet().value(0, 0), sheet().content(0, 0)?.e]).toEqual([held, undefined]);
        },
    );

    const red = { bl: 1, fc: '#ff0000' } as const;
    const pie = [{ v: 'red ' }, { v: 'apple', ...red }, { v: ' pie' }];
    test.each([
        ['a styled word', pie, 'apple', 'pear', [{ v: 'red ' }, { v: 'pear', ...red }, { v: ' pie' }]],
        ['a plain word', pie, 'pie', 'tart', [{ v: 'red ' }, { v: 'apple', ...red }, { v: ' tart' }]],
        ['several matches', pie, 'p', 'bb', [{ v: 'red ' }, { v: 'abbbble', ...red }, { v: ' bbie' }]],
        ['a match across runs', pie, 'd app', 'X', [{ v: 'reX' }, { v: 'le', ...red }, { v: ' pie' }]],
        ['a run emptied', pie, 'apple', '', [{ v: 'red ' }, { v: ' pie' }]],
        ['a match of nothing', [{ v: 'ax', ...red }, { v: 'b' }], 'x*', '-', [{ v: '-a-', ...red }, { v: '-b-' }]],
        ['a number', [{ v: 'abc', ...red }], 'abc', '5', [{ v: '5', ...red }]],
    ])('a styled text keeps its styles: %s', (_, runs, query, replacement, left) => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: { s: runs, link } } });
        const cells = [{ sheetId: 's1', r: 0, c: 0 }];
        expect(replaceCells(ctx, apply, cells, query, replacement, { ...opts, regex: true }, false)).toBe(1);
        expect([sheet().content(0, 0)?.s, sheet().content(0, 0)?.link]).toEqual([left, link]);
    });

    test('a styled text keeps the case of each match where asked, and is empty once all of it is replaced', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: { s: [{ v: 'Cat ' }, { v: 'cat', ...red }] } } });
        const cells = [{ sheetId: 's1', r: 0, c: 0 }];
        replaceCells(ctx, apply, cells, 'cat', 'dog', opts, true);
        expect(sheet().content(0, 0)?.s).toEqual([{ v: 'Dog ' }, { v: 'dog', ...red }]);
        replaceCells(ctx, apply, cells, '.*', '', { ...opts, regex: true }, false);
        expect(sheet().content(0, 0)).toBeNull();
    });
});
