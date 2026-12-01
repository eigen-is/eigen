import { describe, expect, test } from 'bun:test';
import { FUNCTIONS } from '../../functions/library';
import { fn, NUMBER } from '../../functions/registry';
import type { SheetSource } from '../../index';
import { DIV0, Engine, REF } from '../../index';
import { Recalc } from '../../recalc/recalc';
import { Workbook } from '../../store/workbook';
import type { TestCell } from '../store/support';
import { source } from '../store/support';
import { addSheet, pendingAt } from './support';

// A load says once whether its values are what a full pass computed. Then every one is trusted, a formula with no
// value is a blank result and the open computes nothing; else no value of a formula is, and every formula is
// computed. `settled` says which a walk of the engine is.

function opened(cells: readonly TestCell[], computed: boolean): Engine {
    return new Engine([source('s', cells)], 0, 0, computed);
}

function shown(engine: Engine, columns: number): unknown[] {
    return Array.from({ length: columns }, (_, column) => {
        const value = engine.valueOf('s', 0, column);
        return typeof value === 'object' && value !== null ? value.text : value;
    });
}

// A walk of the engine as a load takes it: the snapshot a host writes.
function walked(engine: Engine): SheetSource[] {
    return [{ id: 's', name: 's', cells: (cell) => engine.cells('s', cell) }];
}

describe('the five cases', () => {
    test('a formula with no value that a valued one reads is found on a loop, or the values stand', () => {
        const cells: TestCell[] = [
            [0, 0, null, '=IF(RC[1]="x",RC[2],1)'],
            [0, 1, 'x', '=RC[-1]&"x"'],
        ];
        const fresh = opened(cells, false);
        fresh.recalc();
        expect(shown(fresh, 2)).toEqual(['#REF!', '#REF!']);
        const trusted = opened(cells, true);
        expect(trusted.recalc()).toEqual({ changed: [] });
        expect(shown(trusted, 2)).toEqual([null, 'x']);
    });

    test('a valued reader of a formula that is blank now is computed again, or keeps its value', () => {
        const cells: TestCell[] = [
            [0, 0, null, '=RC[1]'],
            [0, 2, 6, '=RC[-2]+1'],
        ];
        const fresh = opened(cells, false);
        fresh.recalc();
        expect(shown(fresh, 3)).toEqual([null, null, 1]);
        const trusted = opened(cells, true);
        trusted.recalc();
        expect(shown(trusted, 3)).toEqual([null, null, 6]);
    });

    test('the walk after a write that no pass followed heals once loaded as not computed', () => {
        const engine = opened(
            [
                [0, 0, 1],
                [0, 1, null, '=RC[-1]+1'],
            ],
            false,
        );
        engine.recalc();
        engine.setValue('s', 0, 0, 5);
        const again = new Engine(walked(engine), 0, 0, false);
        again.recalc();
        expect(shown(again, 2)).toEqual([5, 6]);
    });

    test('a formula typed after the last pass is computed once loaded as not computed, and stays blank if trusted', () => {
        const engine = opened([[0, 0, 5]], false);
        engine.recalc();
        engine.setFormula('s', 0, 1, '=RC[-1]+1');
        const again = new Engine(walked(engine), 0, 0, false);
        again.recalc();
        expect(shown(again, 2)).toEqual([5, 6]);
        const lied = new Engine(walked(engine), 0, 0, true);
        lied.recalc();
        expect(shown(lied, 2)).toEqual([5, null]);
    });
});

// A recalc over one sheet whose functions are those of this build and RAN, which counts its calls.
function counted(cells: readonly TestCell[], computed: boolean) {
    const count = { ran: 0 };
    const ran = fn('RAN', [NUMBER], (number) => {
        count.ran += 1;
        return number;
    });
    const workbook = new Workbook([source('s', cells)], computed);
    const recalc = new Recalc(workbook, new Map([...FUNCTIONS, [ran.name, ran]]), 0, 0, computed);
    return { count, recalc };
}

describe('the open', () => {
    // Blank mirrors of blank cells, and readers of all of them that came with what they computed.
    const cells: TestCell[] = [];
    for (let row = 0; row < 200; row += 1) {
        cells.push([row, 1, null, '=IF(RAN(1),RC[-1])'], [row, 2, row % 3, '=RAN(COUNT(R1C2:RC2)+MOD(ROW()-1,3))']);
    }

    test('of a computed snapshot reads no formula and changes nothing', () => {
        const { count, recalc } = counted(cells, true);
        expect(recalc.pass(null)).toEqual({ changed: [] });
        expect(count.ran).toBe(0);
    });

    test('of a computed snapshot trusts a formula that came with #REF!, on a loop or not, and computes nothing', () => {
        const { count, recalc } = counted(
            [
                [0, 0, REF, '=RC'],
                [0, 1, REF, '=RC[-1]+RAN(1)'],
                [0, 2, 'kept1', '=IFERROR(RC[-1],"kept")&RAN(1)'],
                [0, 3, 1, '=RAN(1)'],
                [1, 0, REF],
                [1, 1, REF, '=RC[-1]+RAN(1)'],
                [2, 0, DIV0, '=RAN(1)/0'],
                [2, 1, 7, '=IFERROR(RC[-1],7)+RAN(0)'],
            ],
            true,
        );
        expect(recalc.settled()).toBe(true);
        expect(recalc.pass(null)).toEqual({ changed: [] });
        expect(count.ran).toBe(0);
    });

    test('of one that is not computed computes every formula once', () => {
        const { count, recalc } = counted(cells, false);
        recalc.pass(null);
        expect(count.ran).toBe(400);
    });

    test('of a computed snapshot, then a write: a reader of a formula that came with #REF! is computed again', () => {
        const cells: TestCell[] = [
            [0, 0, REF, '=IF(RC[3],5,[gone]!R1C1)'],
            [0, 1, 7, '=IFERROR(RC[-1],7)'],
        ];
        const engine = opened(cells, true);
        engine.setValue('s', 0, 3, true);
        engine.recalc();
        expect(shown(engine, 2)).toEqual([5, 5]);
    });

    test('of a computed snapshot, then a write: a reader of a loop that the write puts on it is found on it', () => {
        const cells: TestCell[] = [
            [0, 0, REF, '=RC[1]+RC[3]'],
            [0, 1, REF, '=RC[-1]'],
            [0, 2, 7, '=IFERROR(RC[-2],7)'],
        ];
        const engine = opened(cells, true);
        engine.setFormula('s', 0, 3, '=RC[-1]');
        engine.recalc();
        expect(shown(engine, 4)).toEqual(['#REF!', '#REF!', '#REF!', '#REF!']);
    });

    test('of a computed snapshot, then a rename: a reader of a formula that came with #REF! is computed again', () => {
        const cells: TestCell[] = [
            [0, 0, REF, '=IF(INDIRECT("t!A1")=1,5,[gone]!R1C1)'],
            [0, 1, 7, '=IFERROR(RC[-1],7)'],
        ];
        const engine = new Engine([source('s', cells), source('u', [[0, 0, 1]])], 0, 0, true);
        engine.renameSheet('u', 't');
        engine.recalc();
        expect(shown(engine, 2)).toEqual([5, 5]);
    });

    test('of one that is not computed keeps the value a formula this build cannot evaluate came with', () => {
        const engine = opened(
            [
                [0, 0, 4, "='[b.xlsx]S'!R1C1"],
                [0, 1, 9, '=RC[-1]*2'],
            ],
            false,
        );
        engine.recalc();
        expect(shown(engine, 2)).toEqual([4, 8]);
    });

    // As Excel's cached result of a function the engine lacks, such as GETPIVOTDATA, until the formula is computed.
    test('of one that is not computed keeps the value a call of a function this build lacks came with', () => {
        const cells: TestCell[] = [
            [0, 0, 3],
            [0, 1, 42, '=GETPIVOTDATA("x",RC[-1])'],
            [0, 2, 0, '=RC[-1]+1'],
            [0, 3, 'kept', '=IFERROR(NOSUCH(),"")'],
            [0, 4, null, '=NOSUCH(RC[-4])'],
            [0, 5, 7, '=IFERROR(NOSUCH(),5)+RC[-5]'],
        ];
        const engine = opened(cells, false);
        engine.recalc();
        expect([shown(engine, 6), engine.settled()]).toEqual([[3, 42, 43, 'kept', '#NAME?', 7], true]);
        const added = opened([[0, 0, 1]], true);
        addSheet(added, source('t', cells), 1);
        added.recalc();
        expect([1, 2, 3].map((column) => added.valueOf('t', 0, column))).toEqual([42, 43, 'kept']);
    });

    test('of sheets added together keeps such a call that reads a later one of them, as a load keeps it', () => {
        const engine = opened([[0, 0, 1]], true);
        const lacking = source('t', [[0, 0, 5, '=NOSUCH([u]!R1C1)']]);
        // The sheets take the places from the one given on, in list order.
        engine.addSheets([lacking, source('u', [[0, 0, 2, '=SHEET()']])], 1, []);
        engine.recalc();
        expect([engine.valueOf('t', 0, 0), engine.valueOf('u', 0, 0)]).toEqual([5, 3]);
    });

    test('of one that is not computed computes such a call once what it reads changes, or it is typed', () => {
        const engine = opened(
            [
                [0, 0, 3],
                [0, 1, 42, '=GETPIVOTDATA("x",RC[-1])'],
                [0, 2, 0, '=RC[-1]+1'],
                [0, 3, 'kept', '=IFERROR(NOSUCH(),"")'],
            ],
            false,
        );
        engine.recalc();
        engine.setValue('s', 0, 0, 4);
        engine.setFormula('s', 0, 4, '=NOSUCH()', 9);
        engine.recalc();
        expect(shown(engine, 5)).toEqual([4, '#NAME?', '#NAME?', 'kept', '#NAME?']);
    });

    test('of a walk a halted pass left computes such a call it had still to compute, as the engine walked would', () => {
        // A2 reads enough cells for the host to be asked, and is computed before B1, which the halt leaves flagged.
        const column: TestCell[] = Array.from({ length: 3000 }, (_, row) => [row + 2, 0, 1]);
        const live = opened(
            [
                [0, 0, 3],
                [1, 0, 3003, '=R[-1]C+SUM(R3C1:R3002C1)'],
                [0, 1, 42, '=GETPIVOTDATA("x",RC[-1])'],
                [0, 2, 'kept', '=IFERROR(NOSUCH(),"")'],
                ...column,
            ],
            true,
        );
        live.setValue('s', 0, 0, 4);
        live.recalc(() => true);
        expect([live.settled(), live.valueOf('s', 0, 1)]).toEqual([false, 42]);
        const reloaded = new Engine(walked(live), 0, 0, live.settled());
        reloaded.recalc();
        live.recalc();
        expect(shown(reloaded, 3)).toEqual(shown(live, 3));
        expect(shown(reloaded, 3)).toEqual([4, '#NAME?', 'kept']);
    });

    // A defined name the importer could not write in, such as one into another workbook, is a name this build lacks.
    test('of one that is not computed keeps the value a name it cannot resolve came with, until it computes', () => {
        const engine = opened(
            [
                [0, 0, 3],
                [0, 1, 42, '=Prices*RC[-1]'],
                [0, 2, 0, '=RC[-1]+1'],
                [0, 3, 5, '=IFERROR(Rate,5)'],
                [0, 4, null, '=Rate'],
            ],
            false,
        );
        engine.recalc();
        expect([shown(engine, 5), engine.settled()]).toEqual([[3, 42, 43, 5, '#NAME?'], true]);
        const walk: unknown[] = [];
        engine.cells('s', (_row, _column, value) => walk.push(value));
        expect(walk.slice(0, 4)).toEqual([3, 42, 43, 5]);
        engine.setValue('s', 0, 0, 4);
        engine.recalc();
        expect(shown(engine, 4)).toEqual([4, '#NAME?', '#NAME?', 5]);
    });

    test('of a computed snapshot computes no formula this build cannot evaluate that holds #REF!', () => {
        const { count, recalc } = counted(
            [
                [0, 0, REF, "='[b.xlsx]S'!R1C1"],
                [0, 1, 7, '=IFERROR(RC[-1],7)+RAN(0)'],
            ],
            true,
        );
        expect(recalc.settled()).toBe(true);
        expect(recalc.pass(null)).toEqual({ changed: [] });
        expect(count.ran).toBe(0);
    });

    test('of a computed snapshot gives such a formula with no value #REF!, and computes its readers', () => {
        const engine = opened(
            [
                [0, 0, null, "='[b.xlsx]S'!R1C1"],
                [0, 1, 0, '=ISREF(RC[-1])+ISERROR(RC[-1])'],
            ],
            true,
        );
        expect([engine.valueOf('s', 0, 0), pendingAt(engine, 's', 0, 0), engine.settled()]).toEqual([
            REF,
            false,
            false,
        ]);
        expect(engine.recalc().changed).toEqual([0, 1, 0, 0]);
        expect(shown(engine, 2)).toEqual(['#REF!', 2]);
        expect(engine.settled()).toBe(true);
    });
});

describe('settled', () => {
    const chain: TestCell[] = [
        [0, 0, 1],
        [0, 1, null, '=RC[-1]+1'],
        [0, 2, null, '=RC[-1]+1'],
        [0, 3, null, '=SUM(R1C1:R3C1)'],
    ];

    test('is false for a load that is not computed until a pass ends, and true for one that is', () => {
        const engine = opened(chain, false);
        expect(engine.settled()).toBe(false);
        engine.recalc();
        expect(engine.settled()).toBe(true);
        expect(new Engine(walked(engine), 0, 0, true).settled()).toBe(true);
        expect(opened([[0, 0, 1]], false).settled()).toBe(true);
    });

    test('is false with a write waiting for a pass, though nothing reads it', () => {
        const engine = opened(chain, false);
        engine.recalc();
        engine.setValue('s', 5, 5, 1);
        expect(engine.settled()).toBe(false);
        engine.recalc();
        expect(engine.settled()).toBe(true);
        engine.setFormula('s', 6, 5, '=1+1');
        expect(engine.settled()).toBe(false);
        engine.recalc();
        engine.clear('s', 6, 5);
        expect(engine.settled()).toBe(false);
    });

    test('is false after any structural edit, and after an added sheet', () => {
        const engine = opened(chain, false);
        engine.recalc();
        // An inserted row inside the sum changes no value, yet every structural edit waits for a pass: it may move a draw.
        engine.editLines({ insert: true, spans: [[1, 1]], sheet: 's', rows: true });
        expect(engine.settled()).toBe(false);
        engine.recalc();
        engine.editLines({ insert: false, spans: [[0, 0]], sheet: 's', rows: false });
        expect(engine.settled()).toBe(false);
        engine.recalc();
        expect(engine.settled()).toBe(true);
        addSheet(engine, source('t', [[0, 0, 7, '=1+1']]), 1);
        expect(engine.settled()).toBe(false);
        engine.recalc();
        expect([engine.settled(), engine.valueOf('t', 0, 0)]).toEqual([true, 2]);
    });

    test('after a line edit or a move of a draw that no clock followed, a computed load holds a fresh recalc', () => {
        const engine = opened([[0, 0, null, '=RAND()']], false);
        engine.recalc();
        const held = (row: number, column: number) => {
            engine.recalc();
            const fresh = new Engine(walked(engine), 0, 0, false);
            fresh.recalc();
            const trusted = new Engine(walked(engine), 0, 0, engine.settled());
            expect(trusted.valueOf('s', row, column)).toBe(fresh.valueOf('s', row, column));
        };
        engine.editLines({ insert: true, spans: [[0, 0]], sheet: 's', rows: true });
        held(1, 0);
        const move = { fromSheet: 's', row: 1, column: 0, rows: 1, columns: 1, toSheet: 's', toRow: 3, toColumn: 2 };
        engine.moveCells(move);
        held(3, 2);
    });

    test('is false once a clock is set, until a pass stamps it', () => {
        const engine = opened([[0, 0, null, '=NOW()']], false);
        engine.recalc();
        engine.setClock(46_000, 3);
        expect(engine.settled()).toBe(false);
        engine.recalc();
        expect([engine.settled(), engine.valueOf('s', 0, 0)]).toEqual([true, 46_000]);
    });
});
