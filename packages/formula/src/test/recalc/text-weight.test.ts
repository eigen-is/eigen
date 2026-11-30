import { describe, expect, test } from 'bun:test';
import type { CellSink, SheetSource } from '../../index';
import { CALC, Engine } from '../../index';
import { MOST_TEXT } from '../../text';

const NO_CAP = Number.POSITIVE_INFINITY;
// The longest text one formula makes.
const LONGEST = 32_767;
// How many cells of the longest text fit: the next takes the workbook past the bound.
const FIT = Math.floor(MOST_TEXT / LONGEST);
const REPT = '=REPT("x",32767)';
const COPY = '=R1C1';

function sheet(id: string, cells: (cell: CellSink) => void): SheetSource {
    return { id, name: id, cells };
}

// A1 the longest text, and A2 down `copies` formulas that each hold it again: the review's text bomb.
function bomb(copies: number): SheetSource {
    return sheet('a', (cell) => {
        cell(0, 0, null, REPT);
        for (let row = 1; row <= copies; row += 1) cell(row, 0, null, COPY);
    });
}

function settle(engine: Engine): void {
    while (engine.recalc(NO_CAP).stopped);
}

// The characters of text the formulas hold, and how many formulas are #CALC!.
function held(engine: Engine, sheets: readonly string[]): { text: number; calc: number } {
    let text = 0;
    let calc = 0;
    for (const id of sheets) {
        engine.cells(id, (_row, _column, value, formula) => {
            if (formula === null) return;
            if (typeof value === 'string') text += value.length;
            if (value === CALC) calc += 1;
        });
    }
    return { text, calc };
}

describe('the computed text a workbook holds is bounded', () => {
    test('a load computes the bomb to the bound and no further', () => {
        const engine = new Engine([bomb(30_000)], 0, 0, false);
        settle(engine);
        expect(held(engine, ['a'])).toEqual({ text: FIT * LONGEST, calc: 30_001 - FIT });
        expect(engine.valueOf('a', FIT - 1, 0)).toHaveLength(LONGEST);
        expect(engine.valueOf('a', FIT, 0)).toBe(CALC);
    });

    test('a fill of the same shape stops at the same cell', () => {
        const engine = new Engine([sheet('a', (cell) => cell(0, 0, null, REPT))], 0, 0, false);
        settle(engine);
        engine.fillFormula('a', 1, 0, 30_000, 0, COPY);
        settle(engine);
        expect(held(engine, ['a'])).toEqual({ text: FIT * LONGEST, calc: 30_001 - FIT });
        expect(engine.valueOf('a', FIT, 0)).toBe(CALC);
    });

    test('a cell that reads a formula past the bound reads #CALC!, which its own IFERROR catches', () => {
        const engine = new Engine([bomb(FIT)], 0, 0, false);
        settle(engine);
        engine.setFormula('a', 0, 1, `=IFERROR(LEN(R[${FIT}]C[-1]),"over")`);
        engine.setFormula('a', 1, 1, `=LEN(R[${FIT - 2}]C[-1])`);
        settle(engine);
        expect(engine.valueOf('a', 0, 1)).toBe('over');
        expect(engine.valueOf('a', 1, 1)).toBe(LONGEST);
    });

    test('a text that takes the workbook to the bound exactly is held', () => {
        const engine = new Engine([bomb(FIT - 1)], 0, 0, false);
        settle(engine);
        const room = MOST_TEXT - FIT * LONGEST;
        engine.setFormula('a', 0, 1, `=REPT("z",${room})`);
        engine.setFormula('a', 1, 1, '="z"');
        settle(engine);
        expect(engine.valueOf('a', 0, 1)).toHaveLength(room);
        expect(engine.valueOf('a', 1, 1)).toBe(CALC);
    });

    test('a formula at the bound computed again gives back its own text first', () => {
        const engine = new Engine(
            [
                sheet('a', (cell) => {
                    cell(0, 1, 'x', null);
                    for (let row = 0; row < FIT; row += 1) cell(row, 0, null, '=REPT(R1C2,32767)');
                }),
            ],
            0,
            0,
            false,
        );
        settle(engine);
        engine.setValue('a', 0, 1, 'y');
        settle(engine);
        expect(held(engine, ['a'])).toEqual({ text: FIT * LONGEST, calc: 0 });
        expect(engine.valueOf('a', FIT - 1, 0)).toBe('y'.repeat(LONGEST));
    });

    test('passes of any cap hold the same cells past the bound as one pass', () => {
        const whole = new Engine([bomb(600)], 0, 0, false);
        settle(whole);
        const capped = new Engine([bomb(600)], 0, 0, false);
        while (capped.recalc(7).stopped);
        for (let row = 0; row <= 600; row += 1) expect(capped.valueOf('a', row, 0)).toBe(whole.valueOf('a', row, 0));
    });

    test('text a host writes counts with the computed: past the bound the formula is #CALC!', () => {
        const long = 'y'.repeat(LONGEST);
        const engine = new Engine(
            [
                sheet('a', (cell) => {
                    for (let row = 0; row < FIT - 1; row += 1) cell(row, 1, long, null);
                    cell(0, 0, null, REPT);
                    cell(1, 0, null, '=R1C2');
                }),
            ],
            0,
            0,
            false,
        );
        settle(engine);
        expect(engine.valueOf('a', 0, 0)).toHaveLength(LONGEST);
        expect(engine.valueOf('a', 1, 0)).toBe(CALC);
    });

    test('a kept formula keeps the value it was given past the bound, when a sheet it spans comes', () => {
        const long = 'y'.repeat(LONGEST);
        const engine = new Engine(
            [
                sheet('Sheet1', (cell) => {
                    for (let row = 0; row < FIT + 1; row += 1) cell(row, 1, long, null);
                    cell(0, 0, 'kept', '=SUM(Sheet1:Sheet3!R1C3)');
                }),
            ],
            0,
            0,
            false,
        );
        settle(engine);
        expect(engine.isGiven('Sheet1', 0, 0)).toBe(true);
        engine.addSheet(
            sheet('Sheet2', () => {}),
            1,
        );
        settle(engine);
        expect(engine.valueOf('Sheet1', 0, 0)).toBe('kept');
    });

    test('a computed load holds what it was given and counts it', () => {
        const x = 'x'.repeat(LONGEST);
        const engine = new Engine(
            [
                sheet('a', (cell) => {
                    cell(0, 0, x, REPT);
                    for (let row = 1; row < FIT; row += 1) cell(row, 0, x, COPY);
                }),
            ],
            0,
            0,
            true,
        );
        engine.setFormula('a', FIT, 0, COPY);
        settle(engine);
        expect(engine.valueOf('a', FIT - 1, 0)).toHaveLength(LONGEST);
        expect(engine.valueOf('a', FIT, 0)).toBe(CALC);
    });
});

describe('text a cell lets go of is weight the workbook can hold again', () => {
    // A workbook at the bound, with a second sheet `b` that holds part of it, and a probe formula past it at A(FIT+1).
    function full(): Engine {
        const engine = new Engine(
            [
                bomb(FIT - 11),
                sheet('b', (cell) => {
                    for (let row = 0; row < 10; row += 1) cell(row, 0, null, "='a'!R1C1");
                }),
            ],
            0,
            0,
            false,
        );
        settle(engine);
        engine.setFormula('a', FIT, 0, COPY);
        settle(engine);
        expect(engine.valueOf('a', FIT, 0)).toBe(CALC);
        expect(held(engine, ['a', 'b']).text).toBe(FIT * LONGEST);
        return engine;
    }

    // After `release`, a new formula holds text again, and what the formulas hold is what was counted.
    function expectReleased(release: (engine: Engine) => void, sheets = ['a', 'b']): void {
        const engine = full();
        release(engine);
        settle(engine);
        engine.setFormula('a', 2 * FIT, 2, "='a'!R1C1");
        settle(engine);
        expect(engine.valueOf('a', 2 * FIT, 2)).toHaveLength(LONGEST);
        expect(held(engine, sheets).text).toBeLessThanOrEqual(MOST_TEXT);
    }

    test('with nothing let go, the next formula is #CALC!', () => {
        const engine = full();
        engine.setFormula('a', 2 * FIT, 2, "='a'!R1C1");
        settle(engine);
        expect(engine.valueOf('a', 2 * FIT, 2)).toBe(CALC);
    });

    test('a value written over a formula', () => expectReleased((engine) => engine.setValue('a', 5, 0, 1)));
    test('a clear', () => expectReleased((engine) => engine.clear('a', 5, 0)));
    test('a formula whose text is shorter now', () => expectReleased((engine) => engine.setFormula('a', 5, 0, '="y"')));
    test('a fill over formulas', () => expectReleased((engine) => engine.fillFormula('a', 5, 0, 6, 0, '=1')));
    test('a deleted row', () =>
        expectReleased((engine) => engine.editLines({ insert: false, spans: [[5, 5]], sheet: 'a', rows: true })));
    test('a deleted column', () =>
        expectReleased((engine) => engine.editLines({ insert: false, spans: [[0, 0]], sheet: 'b', rows: false })));
    test('a removed sheet', () => expectReleased((engine) => engine.removeSheet('b'), ['a']));
    test('a block moved over formulas', () =>
        expectReleased((engine) =>
            engine.moveCells({
                fromSheet: 'a',
                row: 2 * FIT + 5,
                column: 0,
                rows: 2,
                columns: 1,
                toSheet: 'a',
                toRow: 5,
                toColumn: 0,
            }),
        ));
});

describe('the host text is what the host wrote, the same on every reader whatever it computed', () => {
    const typed = 'y'.repeat(10);
    const given = 'z'.repeat(100);
    // B1 typed, B2 a kept formula with the value it was given, A1 the longest text to compute.
    function written(): Engine {
        return new Engine(
            [
                sheet('Sheet1', (cell) => {
                    cell(0, 0, null, REPT);
                    cell(0, 1, typed, null);
                    cell(1, 1, given, '=SUM(Sheet1:Sheet3!R1C3)');
                }),
            ],
            0,
            0,
            false,
        );
    }

    test('typed text and a kept formula count, computed text does not', () => {
        const engine = written();
        expect(engine.hostText()).toBe(110);
        settle(engine);
        expect(engine.valueOf('Sheet1', 0, 0)).toHaveLength(LONGEST);
        expect(engine.hostText()).toBe(110);
    });

    test('text moves between the two as a formula or a value is written over it', () => {
        const engine = written();
        settle(engine);
        engine.setValue('Sheet1', 0, 2, 'w');
        engine.setFormula('Sheet1', 0, 1, '=R1C3');
        settle(engine);
        expect(engine.valueOf('Sheet1', 0, 1)).toBe('w');
        expect(engine.hostText()).toBe(101);
        engine.setValue('Sheet1', 0, 1, 'vv');
        engine.clear('Sheet1', 1, 1);
        expect(engine.hostText()).toBe(3);
        engine.fillFormula('Sheet1', 0, 2, 1, 2, '=SUM(Sheet1:Sheet3!R1C3)', 'kept');
        expect(engine.hostText()).toBe(10);
        engine.removeSheet('Sheet1');
        expect(engine.hostText()).toBe(0);
    });
});
