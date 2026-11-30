import { describe, expect, spyOn, test } from 'bun:test';
import { EditRefusal, Engine } from '../../index';
import { Column } from '../../store/column';
import { GRID_COLUMNS, GRID_ROWS } from '../../text';
import { oneSpan } from '../edit/support';
import { engineOf, pendingAt } from './support';

const NO_CAP = Number.POSITIVE_INFINITY;
const INDEX = 1;

function workbook(): Engine {
    const engine = engineOf({
        s1: { A1: 5, A2: '=C1*2', C1: 7, C3: 2, B3: '=SUM(A:A)', D4: '=A1+C3', E1: '=SUM(1:1)', F6: '=$A$1+F5' },
        s2: { A1: '=Sheet1!C1+Sheet1!A1', B2: '=SUM(Sheet1!B:D)', C3: '=SUM(Sheet1!2:4)' },
    });
    engine.recalc(NO_CAP);
    return engine;
}

function show(value: unknown): string {
    if (value === null) return '';
    if (typeof value === 'object' && 'text' in value) return String(value.text);
    return `${typeof value}:${String(value)}`;
}

// Per cell that holds something, wherever the edit left it: its text, its value and whether it waits.
function read(engine: Engine): string[] {
    const cells: string[] = [];
    for (const sheet of ['s1', 's2']) {
        for (let column = 0; column <= engine.lastColumn(sheet); column += 1) {
            for (let row = 0; row < engine.columnLength(sheet, column); row += 1) {
                const text = engine.formulaOf(sheet, row, column);
                const value = show(engine.valueOf(sheet, row, column));
                const waits = pendingAt(engine, sheet, row, column);
                if (text !== null || value !== '') cells.push(`${sheet} ${row},${column} ${text} ${value} ${waits}`);
            }
        }
    }
    return cells;
}

// The blocks of formulas `run` gives a shape, and of those the ones that held it already, which a fill does not need.
function fills(run: () => void): { blocks: number; kept: number } {
    const fill = Column.prototype.fillShape;
    let blocks = 0;
    let kept = 0;
    const spy = spyOn(Column.prototype, 'fillShape').mockImplementation(function (this: Column, top, bottom, shape) {
        blocks += 1;
        if (this.shape.subarray(top, bottom + 1).every((held) => held === shape)) kept += 1;
        fill.call(this, top, bottom, shape);
    });
    try {
        run();
        return { blocks, kept };
    } finally {
        spy.mockRestore();
    }
}

// A workbook loaded with the cells an engine holds, where it holds them: what the edit left, built without the edit.
function loaded(engine: Engine): Engine {
    const sheets = [
        { id: 's1', name: 'Sheet1' },
        { id: 's2', name: 'Sheet2' },
    ].map(({ id, name }) => {
        const cells: [number, number, number | null, string | null][] = [];
        for (let column = 0; column <= engine.lastColumn(id); column += 1) {
            for (let row = 0; row < engine.columnLength(id, column); row += 1) {
                const text = engine.formulaOf(id, row, column);
                const value = engine.valueOf(id, row, column);
                if (text !== null) cells.push([row, column, null, text]);
                else if (typeof value === 'number') cells.push([row, column, value, null]);
            }
        }
        return {
            id,
            name,
            cells: (cell: (row: number, column: number, value: number | null, text: string | null) => void) => {
                for (const each of cells) cell(...each);
            },
        };
    });
    return new Engine(sheets, 0, 0, false);
}

const COUNTS = [
    1,
    2,
    GRID_COLUMNS - INDEX,
    GRID_COLUMNS,
    100_000,
    GRID_ROWS - INDEX,
    GRID_ROWS,
    2 ** 31,
    2 ** 32,
    Number.MAX_SAFE_INTEGER,
    2 ** 53,
    2 ** 60,
    1e300,
];
const EDITS = [true, false].flatMap((rows) =>
    [true, false].flatMap((insert) =>
        COUNTS.map((count): [string, string, number, boolean, boolean] => [
            insert ? 'inserted' : 'deleted',
            rows ? 'rows' : 'columns',
            count,
            insert,
            rows,
        ]),
    ),
);

describe('lines up to the end of the grid are edited, or push a cell off it; lines past its end are no lines', () => {
    test.each(EDITS)('%s %s, %d of them', (_, __, count, insert, rows) => {
        const lines = rows ? GRID_ROWS : GRID_COLUMNS;
        const engine = workbook();
        const twin = workbook();
        const edit = { insert, spans: oneSpan(INDEX, count), sheet: 's1', rows };
        if (count > lines - INDEX) {
            expect(() => engine.editLines(edit)).toThrow(RangeError);
            expect(read(engine)).toEqual(read(twin));
            return;
        }
        // The last cell of the sheet is on its sixth row and in its sixth column.
        if (insert && count >= lines - 5) {
            expect(() => engine.editLines(edit)).toThrow(EditRefusal);
            expect(read(engine)).toEqual(read(twin));
            return;
        }
        // Every edit here rewrites a formula, and one whose text it leaves is not filled again.
        const filled = fills(() => engine.editLines(edit));
        expect(filled.blocks).toBeGreaterThan(0);
        expect(filled.kept).toBe(0);
        const direct = loaded(engine);
        engine.recalc(NO_CAP);
        direct.recalc(NO_CAP);
        expect(read(engine)).toEqual(read(direct));
        expect(engine.slots()).toBe(direct.slots());
        expect(read(engine)).not.toEqual(read(twin));
        // What the edit left takes writes and edits as any workbook does.
        for (const each of [engine, direct]) {
            each.setValue('s1', 0, 0, 6);
            each.editLines({ insert: true, spans: [[0, 0]], sheet: 's1', rows });
            each.recalc(NO_CAP);
        }
        expect(read(engine)).toEqual(read(direct));
        expect(engine.slots()).toBe(direct.slots());
    });
});
