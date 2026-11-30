import { describe, expect, test } from 'bun:test';
import type { Literal } from '../../index';
import { Engine } from '../../index';
import { random } from '../store/support';
import { pendingAt } from './support';

// A host with a deadline halts a pass: it is asked as bodies run and ranges are read, inside a formula too, and the
// next pass goes on from where the halted one stopped. Every value after halted passes is what one whole pass gives.

const ALL = Number.POSITIVE_INFINITY;
const ROWS = 120;

// Column A holds numbers; B to F each one of these down, so one reads another, loops come and go, a range is carried
// down a block, a reference is worked out, a call is lifted over a range and a criterion scans with a wildcard.
const FORMULAS = [
    '=RC1*2',
    '=SUM(R1C1:RC1)',
    '=IF(RC1>25,"hi"&RC1,"lo")',
    '=1/(RC1-R[1]C1)',
    '=RAND()+RC1',
    `=COUNTIF(R1C1:R${ROWS}C1,">"&RC1)`,
    '=RC2&"x"',
    '=OFFSET(RC1,1,0)+1',
    '=R[1]C4+1',
    '=LEN(RC3)',
    '=N(RC5)+N(RC2)',
    `=SUM(SUMIF(R1C1:R${ROWS}C1,">"&R1C1:R30C1,R1C2:R${ROWS}C2))`,
    '=INDIRECT("A"&ROW())+N(RC3)',
    `=MATCH(RC1,R1C1:R${ROWS}C1,0)`,
    `=SUMPRODUCT(--(R1C1:R${ROWS}C1>RC1))`,
    '=AVERAGE(R1C2:RC2)-MAX(R1C3:RC3)',
    `=SUM(COUNTIFS(R1C1:R${ROWS}C1,">"&ROW(R1:R20),R1C2:R${ROWS}C2,"<40"))`,
    '=SUM(C2)',
    `=COUNTIF(R1C3:R${ROWS}C3,"*i*")`,
    '=N(R[-1]C)+RC1',
];

function cellsOf(engine: Engine): string[] {
    const cells: string[] = [];
    engine.cells('s1', (row, column, value) => {
        const shown = typeof value === 'object' && value !== null && 'text' in value ? value.text : String(value);
        cells.push(`${row},${column} ${shown}`);
    });
    return cells;
}

function bookOf(pick: (n: number) => number): () => Engine {
    const numbers = Array.from({ length: ROWS }, () => pick(50));
    const formulas = Array.from({ length: 5 }, () => FORMULAS[pick(FORMULAS.length)]);
    return () => {
        const engine = new Engine(
            [
                {
                    id: 's1',
                    name: 'One',
                    cells: (cell) => {
                        for (let row = 0; row < ROWS; row += 1) cell(row, 0, numbers[row], null);
                    },
                },
            ],
            45_000,
            1,
            false,
        );
        formulas.forEach((text, at) => {
            engine.fillFormula('s1', 0, at + 1, ROWS - 1, at + 1, text, null);
        });
        return engine;
    };
}

describe('the law of halted passes', () => {
    test('every value after passes halted at random is what one whole pass computes', () => {
        let passes = 0;
        let halted = 0;
        for (let seed = 1; seed <= 60; seed += 1) {
            const next = random(seed * 6_007 + 1);
            const pick = (n: number) => Math.floor(next() * n);
            const build = bookOf(pick);
            const halting = build();
            const whole = build();
            const ask = halting.compile('s1', `=RC1>AVERAGE(R1C2:R${ROWS}C2)`);
            for (let round = 0; round < 6; round += 1) {
                whole.recalc(ALL);
                for (let stopped = true, tries = 0; stopped; tries += 1) {
                    // Past 20 passes the host gives the time to finish, so a formula longer than a halt ends.
                    let left = tries >= 20 ? ALL : 1 + pick(3);
                    const halt = () => {
                        left -= 1;
                        if (left === 0) halted += 1;
                        return left <= 0;
                    };
                    stopped = halting.recalc(pick(2) === 0 ? ALL : 1 + pick(400), halt).stopped;
                    passes += 1;
                    if (pick(3) === 0) ask(pick(ROWS), 9);
                }
                expect([seed, round, cellsOf(halting)]).toEqual([seed, round, cellsOf(whole)]);
                const row = pick(ROWS);
                const value: Literal = pick(50);
                const kind = pick(5);
                const text = FORMULAS[pick(FORMULAS.length)];
                const column = 1 + pick(5);
                for (const engine of [halting, whole]) {
                    engine.setClock(45_000 + round, seed + round);
                    if (kind < 2) engine.setValue('s1', row, 0, value);
                    else if (kind === 2)
                        engine.fillFormula('s1', row, column, Math.min(ROWS - 1, row + 10), column, text, null);
                    else engine.editLines({ sheet: 's1', rows: true, spans: [[row, row]], insert: kind === 3 });
                }
            }
        }
        expect(halted).toBeGreaterThan(passes / 3);
    }, 60_000);
});

describe('a halted pass', () => {
    const slow = () => {
        const engine = new Engine(
            [
                {
                    id: 's1',
                    name: 'One',
                    cells: (cell) => {
                        for (let row = 0; row < 20_000; row += 1) cell(row, 0, row % 97, null);
                    },
                },
            ],
            0,
            0,
            true,
        );
        engine.setFormula('s1', 0, 2, '=SUM(SUMIF(R1C1:R20000C1,">"&R1C1:R200C1,R1C1:R20000C1))');
        return engine;
    };

    test('stops inside one long formula at the first time it is asked, and the next pass finishes it', () => {
        const engine = slow();
        let asked = 0;
        const result = engine.recalc(ALL, () => {
            asked += 1;
            return true;
        });
        expect([result.stopped, asked, engine.settled(), pendingAt(engine, 's1', 0, 2)]).toEqual([
            true,
            1,
            false,
            true,
        ]);
        expect(engine.valueOf('s1', 0, 2)).toBe(null);
        expect(engine.recalc(ALL).stopped).toBe(false);
        expect(engine.settled()).toBe(true);
        const whole = slow();
        whole.recalc(ALL);
        expect(engine.valueOf('s1', 0, 2)).toBe(whole.valueOf('s1', 0, 2));
    });

    test('is asked as the formula reads its ranges, not only between its bodies', () => {
        const engine = slow();
        let asked = 0;
        engine.recalc(ALL, () => {
            asked += 1;
            return false;
        });
        // 200 bodies, each naming two ranges of 20,000 cells.
        expect(asked).toBeGreaterThanOrEqual(400);
        expect(engine.settled()).toBe(true);
    });

    test('is asked between the bodies of a lifted call that reads no range', () => {
        const engine = new Engine([{ id: 's1', name: 'One', cells: () => {} }], 0, 0, true);
        engine.setFormula('s1', 0, 0, '=SUM(LEN(ROW(R1:R50000)&""))');
        expect(engine.recalc(ALL, () => true).stopped).toBe(true);
        expect(engine.recalc(ALL).stopped).toBe(false);
        expect(engine.valueOf('s1', 0, 0)).toBe(238_894);
    });

    test('is asked as a formula makes its arrays, and the next pass makes them again', () => {
        const engine = new Engine([{ id: 's1', name: 'One', cells: () => {} }], 0, 0, true);
        engine.setFormula('s1', 0, 0, '=SUM(ROW(R1:R1000000)*2+1)');
        let asked = 0;
        const result = engine.recalc(ALL, () => {
            asked += 1;
            return true;
        });
        expect([result.stopped, asked, pendingAt(engine, 's1', 0, 0)]).toEqual([true, 1, true]);
        expect(engine.recalc(ALL).stopped).toBe(false);
        expect(engine.valueOf('s1', 0, 0)).toBe(1_000_002_000_000);
    });

    test('is asked once a stride of work, not at every formula', () => {
        const engine = new Engine(
            [
                {
                    id: 's1',
                    name: 'One',
                    cells: (cell) => {
                        for (let row = 0; row < 20_000; row += 1) cell(row, 0, row, null);
                    },
                },
            ],
            0,
            0,
            true,
        );
        engine.fillFormula('s1', 0, 1, 19_999, 1, '=RC1*2', null);
        let asked = 0;
        engine.recalc(ALL, () => {
            asked += 1;
            return false;
        });
        expect(asked).toBeGreaterThan(0);
        expect(asked).toBeLessThanOrEqual(20);
    });

    test('a host that never halts gets the pass a cap alone gives', () => {
        const halting = slow();
        const plain = slow();
        expect(halting.recalc(ALL, () => false)).toEqual(plain.recalc(ALL));
        expect(cellsOf(halting)).toEqual(cellsOf(plain));
    });
});
