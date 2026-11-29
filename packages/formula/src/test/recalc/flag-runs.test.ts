import { describe, expect, test } from 'bun:test';
import { editOf } from '../../edit/map';
import { FUNCTIONS } from '../../functions/library';
import { Recalc } from '../../recalc/recalc';
import type { Column } from '../../store/column';
import type { CellSink } from '../../store/workbook';
import { ChangeKind, Workbook } from '../../store/workbook';
import { GRID_ROWS } from '../../text/a1';

// What flagging a run of rows costs the spans of their column, as a count: the writes into the spans, counted by a
// stand-in for the column's list of them. Every door that flags a run of rows flags it with one span operation.

const ROWS = 5000;

// The writes into the spans of `column` while `act` runs.
function spanWrites(column: Column, act: () => void): number {
    const real = column['flagged'];
    let writes = 0;
    Reflect.set(
        column,
        'flagged',
        new Proxy(real, {
            set(target, key, value) {
                writes += 1;
                return Reflect.set(target, key, value, target);
            },
        }),
    );
    act();
    Reflect.set(column, 'flagged', real);
    return writes;
}

function bookOf(cells: (cell: CellSink) => void, computed: boolean): { workbook: Workbook; recalc: Recalc } {
    const workbook = new Workbook([{ id: 's1', name: 's1', cells }], computed);
    const recalc = new Recalc(workbook, FUNCTIONS, 0, 0, computed);
    recalc.pass(Number.POSITIVE_INFINITY, null);
    return { workbook, recalc };
}

// Numbers in A1 down and, from row `top` of B, a formula of `text` on every row, computed.
function filled(text: string, computed: boolean): (cell: CellSink) => void {
    return (cell) => {
        for (let row = 0; row <= ROWS; row += 1) cell(row, 0, row, null);
        for (let row = 1; row <= ROWS; row += 1) cell(row, 1, computed ? 0 : null, text);
    };
}

describe('a run of rows is flagged with one span operation', () => {
    test('a fill', () => {
        const { workbook } = bookOf((cell) => cell(0, 1, 1, null), false);
        const column = workbook.sheets[0].columns[1];
        const writes = spanWrites(column, () => workbook.fillFormula(workbook.sheets[0], 1, 1, ROWS, 1, '=R[-1]C+1'));
        expect(column.pending).toBe(ROWS);
        expect(writes).toBeLessThan(8);
    });

    test('the formulas a written cell reaches', () => {
        const { workbook, recalc } = bookOf(filled('=R1C1+ROW()', false), false);
        const sheet = workbook.sheets[0];
        const column = sheet.columns[1];
        const writes = spanWrites(column, () => {
            recalc.setValue(sheet, 0, 0, 7);
            recalc.pass(1, null);
        });
        expect([column.pending, workbook.value(column, 1)]).toEqual([ROWS - 1, 9]);
        expect(writes).toBeLessThan(16);
    });

    test('the clock formulas, flagged when the clock is set', () => {
        const { workbook, recalc } = bookOf(filled('=NOW()+ROW()', true), true);
        const column = workbook.sheets[0].columns[1];
        recalc.setClock(1, 0);
        const writes = spanWrites(column, () => recalc.pass(1, null));
        expect(column.pending).toBe(ROWS - 1);
        expect(writes).toBeLessThan(16);
    });

    test('the formulas a structural edit changes', () => {
        const { workbook, recalc } = bookOf(filled('=SUM(R1C1:RC1)', false), false);
        const sheet = workbook.sheets[0];
        const column = sheet.columns[1];
        const writes = spanWrites(column, () =>
            recalc.edit({
                kind: ChangeKind.Lines,
                edit: { sheet: sheet.id, rows: true, axis: editOf(false, [[0, 0]], GRID_ROWS) },
            }),
        );
        expect(column.pending).toBe(ROWS);
        expect(writes).toBeLessThan(16);
    });
});
