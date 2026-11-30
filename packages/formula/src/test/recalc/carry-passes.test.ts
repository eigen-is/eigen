import { describe, expect, test } from 'bun:test';
import { Walk } from '../../eval/walk';
import type { Literal } from '../../index';
import { DIV0, EditRefusal, Engine } from '../../index';
import { Recalc } from '../../recalc/recalc';
import type { Reference } from '../../values/value';
import { random } from '../store/support';
import { pendingAt } from './support';

// A carry holds through the passes of one settle: a pass that stops at its cap changes no cell a carry has passed,
// so a running total costs its rows once however small the passes are, and every value is what one pass and a fresh
// load compute, whatever is asked, written or edited between two passes.

const ALL = Number.POSITIVE_INFINITY;
const CAPS = [1, 2, 5, 16, 200];

// The cells the walks hand out and the rows the recalc settles for the formulas they read, while `run` runs.
function work(run: () => void): number {
    const next = Walk.prototype.next;
    const settle = Recalc.prototype.settleArea;
    let read = 0;
    Walk.prototype.next = function counting(this: Walk) {
        const more = next.call(this);
        if (more) read += this.to - this.from;
        return more;
    };
    Recalc.prototype.settleArea = function counting(this: Recalc, area: Reference) {
        read += (area.bottom - area.top + 1) * (area.right - area.left + 1);
        settle.call(this, area);
    };
    try {
        run();
    } finally {
        Walk.prototype.next = next;
        Recalc.prototype.settleArea = settle;
    }
    return read;
}

// What a value reads as in a comparison: an error by its text.
function shown(value: unknown): unknown {
    return typeof value === 'object' && value !== null && 'text' in value ? value.text : value;
}

// The clock a book was computed with, and its sheets in order with the rows each hides.
type Held = { now: number; seed: number; tabs: { id: string; name: string; hidden: number[] }[] };

const ONE = (hidden: number[] = [], now = 0, seed = 0): Held => ({
    now,
    seed,
    tabs: [{ id: 's1', name: 'One', hidden }],
});

// Every cell of the sheets as lines of text.
function cellsOf(engine: Engine, ids: readonly string[] = ['s1']): string[] {
    const cells: string[] = [];
    for (const id of ids) {
        engine.cells(id, (row, column, value, formula) => {
            cells.push(`${id} ${row},${column} ${formula ?? ''} ${String(shown(value))}`);
        });
    }
    return cells;
}

// The workbook an engine holds as a fresh one, never computed, then computed in one pass.
function fresh(engine: Engine, held: Held): Engine {
    const copy = new Engine(
        held.tabs.map(({ id, name, hidden }) => ({
            id,
            name,
            hidden,
            cells: (cell) =>
                engine.cells(id, (row, column, value, formula) =>
                    cell(row, column, formula === null ? value : null, formula),
                ),
        })),
        held.now,
        held.seed,
        false,
    );
    copy.recalc(ALL);
    return copy;
}

function settle(engine: Engine, cap: number): void {
    while (engine.recalc(cap).stopped);
}

describe('a running total costs its rows once, however small the passes', () => {
    const ROWS = 2_000;
    const totals = (): Engine => {
        const engine = new Engine(
            [
                {
                    id: 's1',
                    name: 'One',
                    cells: (cell) => {
                        for (let row = 0; row < ROWS; row += 1) cell(row, 0, row % 7, null);
                    },
                },
            ],
            0,
            0,
            false,
        );
        engine.fillFormula('s1', 0, 1, ROWS - 1, 1, '=SUM(R1C1:RC1)', null);
        engine.fillFormula('s1', 0, 2, ROWS - 1, 2, '=RC1>AVERAGE(R1C1:RC1)', null);
        engine.recalc(ALL);
        return engine;
    };
    const whole = totals();
    whole.setValue('s1', 0, 0, 50);
    const once = work(() => settle(whole, ALL));

    for (const cap of CAPS) {
        test(`in passes of ${cap}`, () => {
            const engine = totals();
            engine.setValue('s1', 0, 0, 50);
            let passes = 0;
            const read = work(() => {
                for (let stopped = true; stopped; passes += 1) stopped = engine.recalc(cap).stopped;
            });
            expect(passes).toBeGreaterThanOrEqual((2 * ROWS) / cap);
            expect(once).toBeLessThanOrEqual(5 * ROWS);
            expect(read).toBeLessThan(2 * once);
            expect(cellsOf(engine)).toEqual(cellsOf(whole));
        });
    }

    // An ask of the range a total carries, which keys the same slot as the total's, takes no carry from the passes.
    for (const text of ['=SUM(R1C1:RC1)>100', `=RC1>AVERAGE(R1C1:R${ROWS}C1)`, `=RC1>AVERAGE(R1C4:R${ROWS}C4)`]) {
        test(`in passes of 16 with ${text} asked at 40 cells between them`, () => {
            const engine = totals();
            const ask = engine.compile('s1', text);
            engine.setValue('s1', 0, 0, 50);
            let read = 0;
            for (let stopped = true; stopped; ) {
                read += work(() => {
                    stopped = engine.recalc(16).stopped;
                });
                for (let row = 0; row < 40; row += 1) ask(row, 12);
            }
            expect(read).toBeLessThan(2 * once);
            expect(cellsOf(engine)).toEqual(cellsOf(whole));
        });
    }
});

// A book of `ROWS` rows: numbers in A, in B two sums of all of C and below them a running total of C (left of the
// formulas it sums, so it computes them), C the number in A times J1, and a running total of A in D.
const ROWS = 300;
function book(): Engine {
    const engine = new Engine(
        [
            {
                id: 's1',
                name: 'One',
                cells: (cell) => {
                    for (let row = 0; row < ROWS; row += 1) cell(row, 0, (row % 9) + 1, null);
                    cell(0, 9, 2, null);
                },
            },
        ],
        0,
        0,
        false,
    );
    engine.fillFormula('s1', 0, 1, 1, 1, `=SUM(R1C3:R${ROWS}C3)`, null);
    engine.fillFormula('s1', 2, 1, ROWS - 1, 1, '=SUM(R1C3:RC3)', null);
    engine.fillFormula('s1', 0, 2, ROWS - 1, 2, '=RC1*R1C10', null);
    engine.fillFormula('s1', 0, 3, ROWS - 1, 3, '=SUM(R1C1:RC1)', null);
    engine.recalc(ALL);
    return engine;
}

// Runs `steps` on a settled book, one pass of `cap` after each, then settles in passes of `cap`: every cell is what
// the same steps with one whole pass at the end give, and what a fresh load of the result computes.
function agree(steps: readonly ((engine: Engine) => void)[], held: Held = ONE()): void {
    const whole = book();
    for (const step of steps) step(whole);
    whole.recalc(ALL);
    const expected = cellsOf(whole);
    expect(cellsOf(fresh(whole, held))).toEqual(expected);
    for (const cap of CAPS) {
        const engine = book();
        for (const step of steps) {
            step(engine);
            engine.recalc(cap);
        }
        settle(engine, cap);
        expect([cap, cellsOf(engine)]).toEqual([cap, expected]);
    }
}

const write =
    (row: number, column: number, value: Literal) =>
    (engine: Engine): void =>
        engine.setValue('s1', row, column, value);

// Asks a text at every row of the book: each answer is what its twin with relative rows, which takes no carry, gives.
const asks =
    (text: string, twin: (row: number) => string, column: number) =>
    (engine: Engine): void => {
        const ask = engine.compile('s1', text);
        for (let row = 0; row < ROWS; row += 1) {
            const plain = engine.compile('s1', twin(row));
            expect([text, row, shown(ask(row, column))]).toEqual([text, row, shown(plain(row, column))]);
        }
    };

describe('what happens between two passes of a capped run', () => {
    test('nothing', () => {
        agree([write(0, 0, 40)]);
        agree([write(0, 9, 3)]);
    });

    test('a write above, inside and below the range the totals carry', () => {
        agree([write(0, 0, 40), write(2, 0, 7), write(150, 0, -3), write(ROWS - 1, 0, 11), write(ROWS + 5, 0, 1)]);
        agree([write(0, 0, 40), write(150, 0, 'text'), write(10, 0, DIV0), write(10, 0, 2)]);
        agree([write(0, 0, 40), (engine) => engine.clear('s1', 100, 0), (engine) => engine.clear('s1', 100, 2)]);
    });

    test('a formula written into the range', () => {
        const formula = (row: number, column: number, text: string) => (engine: Engine) =>
            engine.setFormula('s1', row, column, text);
        agree([write(0, 0, 40), formula(120, 0, '=R[-1]C+100'), formula(5, 2, '=RC1*5')]);
        agree([write(0, 0, 40), (engine) => engine.fillFormula('s1', 50, 2, 250, 2, '=RC1*3', null)]);
    });

    test('rows inserted and deleted through the range', () => {
        const lines = (first: number, last: number, insert: boolean) => (engine: Engine) => {
            engine.editLines({ sheet: 's1', rows: true, spans: [[first, last]], insert });
        };
        agree([write(0, 0, 40), lines(100, 102, true), write(101, 0, 1_000)]);
        agree([write(0, 0, 40), lines(100, 102, false), lines(0, 0, false)]);
        agree([write(0, 0, 40), lines(20, 20, true), lines(200, 210, false), lines(5, 6, true)]);
    });

    test('a loop through a running total, and its end', () => {
        // A200 reads B250, which sums C1:C250, and C200 reads A200.
        const loop = (engine: Engine) => engine.setFormula('s1', 199, 0, '=R[50]C2');
        agree([write(0, 0, 40), loop]);
        agree([write(0, 0, 40), loop, write(3, 0, 8), write(199, 0, 5)]);
        agree([loop, write(0, 0, 40), write(199, 0, 5), write(0, 0, 41)]);
    });

    test('a new clock under a sum that is carried', () => {
        const held = ONE([], 9, 4);
        const clock = (engine: Engine) => {
            engine.fillFormula('s1', 0, 5, ROWS - 1, 5, '=NOW()+RAND()', null);
            engine.fillFormula('s1', 0, 6, 1, 6, `=SUM(R1C6:R${ROWS}C6)`, null);
            engine.fillFormula('s1', 0, 7, ROWS - 1, 7, '=SUM(R1C6:RC6)', null);
        };
        agree([clock, (engine) => engine.setClock(9, 4)], held);
        const settled = book();
        clock(settled);
        settled.recalc(ALL);
        const before = settled.valueOf('s1', 1, 6);
        settled.setClock(9, 4);
        settled.recalc(ALL);
        expect(settled.valueOf('s1', 1, 6)).not.toBe(before);
        expect(cellsOf(settled)).toEqual(cellsOf(fresh(settled, held)));
    });

    test('the rows a sheet hides', () => {
        const hide = (engine: Engine) => {
            engine.fillFormula('s1', 0, 5, 1, 5, `=SUBTOTAL(109,R1C1:R${ROWS}C1)`, null);
            engine.fillFormula('s1', 0, 6, ROWS - 1, 6, '=SUBTOTAL(109,R1C3:RC3)', null);
        };
        const hidden = [10, 20, 100, 100];
        agree([hide, write(0, 0, 40), (engine) => engine.setRowsOut('s1', hidden, [])], ONE(hidden));
        // Two sums of the subtotals, and the same sum asked before the pass that follows the rows computes them.
        const engine = book();
        engine.fillFormula('s1', 0, 5, 1, 5, `=SUBTOTAL(109,R1C1:R${ROWS}C1)`, null);
        engine.fillFormula('s1', 0, 7, 1, 7, '=SUM(R1C6:R2C6)', null);
        engine.recalc(ALL);
        engine.setRowsOut('s1', hidden, []);
        asks('=SUM(R1C6:R2C6)', (row) => `=SUM(R[${-row}]C6:R[${1 - row}]C6)`, 11)(engine);
        engine.recalc(ALL);
        expect(cellsOf(engine)).toEqual(cellsOf(fresh(engine, ONE(hidden))));
    });

    test('a formula this build cannot evaluate, written with its value into a range that was asked', () => {
        const engine = book();
        const ask = engine.compile('s1', `=SUM(R1C1:R${ROWS}C1)`);
        const before = ask(0, 11);
        engine.setFormula('s1', 4, 0, "='[b.xlsx]S'!R1C1", 505);
        expect(pendingAt(engine, 's1', 4, 0)).toBe(false);
        expect([before, ask(0, 11)]).toEqual([1_491, 1_991]);
    });

    test('an ask of the range a total carries, over the cells still to be computed', () => {
        const total = asks('=SUM(R1C3:RC3)', (row) => `=SUM(R[${-row}]C3:RC3)`, 11);
        const all = asks(`=SUM(R1C3:R${ROWS}C3)`, (row) => `=SUM(R[${-row}]C3:R[${ROWS - 1 - row}]C3)`, 11);
        const totals = asks('=RC1>AVERAGE(R1C2:RC2)', (row) => `=RC1>AVERAGE(R[${-row}]C2:RC2)`, 11);
        // The total the next pass computes first, asked as the pass will read it.
        const ahead = (engine: Engine) => {
            let row = 2;
            while (row < ROWS - 1 && !pendingAt(engine, 's1', row, 1)) row += 1;
            expect(engine.compile('s1', '=SUM(R1C3:RC3)')(row, 11)).toBe(
                engine.compile('s1', `=SUM(R[${-row}]C3:RC3)`)(row, 11),
            );
        };
        const factor = (value: number) => (engine: Engine) => {
            engine.setValue('s1', 0, 9, value);
            all(engine);
        };
        agree([factor(3), total, all, totals, total, write(7, 0, 3), all, total, totals]);
        agree([factor(3), ahead, ahead, factor(4), ahead, write(250, 0, 1), ahead, ahead, ahead, ahead]);
        agree([all, total, write(0, 9, 5), all, ahead, all, ahead]);
    });
});

// The law's book. Sheet One: numbers in A, columns B to F each one formula down, G the formulas they sum, H the
// clock, I a total of itself. Sheet Two: numbers in A and one formula down B.
const SIZE = 36;
const FILLS = [
    '=SUM(R1C7:RC7)',
    '=SUM(R1C1:RC1)',
    `=SUM(R1C7:R${SIZE}C7)`,
    `=RC1>AVERAGE(R1C7:R${SIZE}C7)`,
    `=MAX(RC7:R${SIZE}C7)`,
    `=SUM(R1C8:R${SIZE}C8)`,
    '=SUBTOTAL(109,R1C7:RC7)',
    '=COUNT(C7:C7)+COUNTA(R1C1:RC1)',
    '=MIN(R1C3:RC3)',
    '=SUM(R1C8:RC8)',
    '=SUM(Two!R1C1:RC1)',
    '=SUM(Two!R1C2:RC2)+MAX(R1C7:RC7)',
    '=AVERAGE(Two!R1C2:RC2)',
    '=SUM(R1C2:RC3)',
    '=SUM(R1C9:RC9)',
    '=SUM(R1C7:RC7)+SUM(R1C9:RC9)',
    `=SUM(R1C7:RC7)-SUM(R1C7:R${SIZE}C7)`,
    '=SUBTOTAL(109,Two!R1C2:RC2)',
    '=MAX(R1C6:RC6)',
];
const SOURCES = ['=RC1*2', '=RC1+N(R[-1]C)', '=RC1+ROW()', '=RC1+Two!RC2', '=RC1+N(R[1]C2)'];
const TWO = ['=RC1*3', '=One!RC1+RC1', '=One!RC7+1', '=SUM(One!R1C1:RC1)', '=SUM(R1C1:RC1)+N(One!RC9)'];
const LOOSE = [
    '=R[3]C2',
    '=R[-2]C3+1',
    '=SUM(R1C4:RC4)',
    '=RC1*3',
    '=R[1]C7',
    '=NOW()',
    '=SUM(Two!R1C2:RC2)',
    '=R[2]C9',
    '=SUM(R1C9:RC9)',
    '=RAND()',
];
const CALLS = ['SUM(', 'AVERAGE(', 'MAX(', 'MIN(', 'COUNT(', 'COUNTA(', 'SUBTOTAL(109,', 'SUBTOTAL(104,'];
const RANGES: readonly [string, number, number][] = [
    ['', 1, 1],
    ['', 2, 2],
    ['', 3, 3],
    ['', 7, 7],
    ['', 8, 8],
    ['', 9, 9],
    ['', 2, 3],
    ['', 6, 9],
    ['Two!', 1, 1],
    ['Two!', 2, 2],
    ['Two!', 1, 2],
];

// A text asked at a cell of One, and its twin with every row written from that cell, which takes no carry.
function ruleOf(pick: (n: number) => number): [string, (row: number) => string] {
    const call = CALLS[pick(CALLS.length)];
    const [sheet, left, right] = RANGES[pick(RANGES.length)];
    const whole = pick(3) === 0;
    const compare = pick(4) === 0 ? 'RC1>' : '';
    const text = `=${compare}${call}${sheet}R1C${left}:${whole ? `R${SIZE}` : 'R'}C${right})`;
    const twin = (row: number) =>
        `=${compare}${call}${sheet}R[${-row}]C${left}:${whole ? `R[${SIZE - 1 - row}]` : 'R'}C${right})`;
    return [text, twin];
}

describe('the law of carries through capped passes', () => {
    test('every cell is what whole passes and a fresh load compute, and every ask what no carry answers', () => {
        let stoppedPasses = 0;
        let asked = 0;
        let pendingAsks = 0;
        let compared = 0;
        for (let seed = 1; seed <= 150; seed += 1) {
            const next = random(seed * 7_919 + 13);
            const pick = (n: number) => Math.floor(next() * n);
            const held: Held = {
                now: 1,
                seed,
                tabs: [
                    { id: 's1', name: 'One', hidden: [] },
                    { id: 's2', name: 'Two', hidden: [] },
                ],
            };
            const build = (): Engine =>
                new Engine(
                    held.tabs.map(({ id, name }, place) => ({
                        id,
                        name,
                        cells: (cell) => {
                            for (let row = 0; row < SIZE; row += 1) {
                                cell(row, 0, place === 0 ? (row * seed) % 11 : (row * 3 + seed) % 7, null);
                            }
                        },
                    })),
                    held.now,
                    held.seed,
                    false,
                );
            const capped = build();
            const whole = build();
            const both = (step: (engine: Engine) => void) => {
                let refused = false;
                try {
                    step(whole);
                } catch (thrown) {
                    if (!(thrown instanceof EditRefusal)) throw thrown;
                    refused = true;
                }
                if (!refused) step(capped);
            };
            const ids = held.tabs.map((tab) => tab.id);
            for (let column = 1; column <= 5; column += 1) {
                const text = FILLS[pick(FILLS.length)];
                both((engine) => engine.fillFormula('s1', 0, column, SIZE - 1, column, text));
            }
            const sourced = SOURCES[pick(SOURCES.length)];
            both((engine) => engine.fillFormula('s1', 0, 6, SIZE - 1, 6, sourced));
            both((engine) => engine.fillFormula('s1', 0, 7, SIZE - 1, 7, '=NOW()+RAND()+RC1'));
            both((engine) => engine.setFormula('s1', 0, 8, '=RC1'));
            both((engine) => engine.fillFormula('s1', 1, 8, SIZE - 1, 8, '=RC1+SUM(R1C9:R[-1]C9)/2'));
            const two = TWO[pick(TWO.length)];
            both((engine) => engine.fillFormula('s2', 0, 1, SIZE - 1, 1, two));
            const expectPlain = (text: string, row: number, answer: unknown, twin: string) => {
                const plain = shown(capped.compile('s1', twin)(row, 12));
                expect([seed, text, row, answer]).toEqual([seed, text, row, plain]);
                asked += 1;
            };
            const ask = () => {
                if (pick(3) === 0) {
                    // A text the book holds, asked a few rows down from a row, as the next pass reads it.
                    const text = [...FILLS, ...LOOSE][pick(FILLS.length + LOOSE.length)];
                    const carried = capped.compile('s1', text);
                    let row = pick(SIZE);
                    if (pick(2) === 0) {
                        const column = 1 + pick(5);
                        for (row = 0; row < SIZE - 1 && !pendingAt(capped, 's1', row, column); row += 1);
                    }
                    const n = 1 + pick(4);
                    for (let at = row; at < row + n && at < SIZE; at += 1) {
                        const twin = text
                            .replaceAll('R1C', `R[${-at}]C`)
                            .replaceAll(`R${SIZE}C`, `R[${SIZE - 1 - at}]C`);
                        expectPlain(text, at, shown(carried(at, 12)), twin);
                    }
                    return;
                }
                const [text, twin] = ruleOf(pick);
                const carried = capped.compile('s1', text);
                const pending = !capped.settled();
                const n = 1 + pick(SIZE + 2);
                const up = pick(4) === 0;
                for (let i = 0; i < n; i += 1) {
                    const row = pick(5) === 0 ? pick(SIZE + 2) : up ? n - 1 - i : i;
                    expectPlain(text, row, shown(carried(row, 12)), twin(row));
                    if (pending) pendingAsks += 1;
                }
            };
            for (let step = 0; step < 60; step += 1) {
                const sheet = pick(4) === 0 ? 's2' : 's1';
                const row = pick(SIZE);
                const kind = pick(26);
                if (kind < 5) {
                    const value = [pick(10), pick(100) / 4, -pick(9), 'a', true, DIV0][pick(6)];
                    const column = pick(3) === 0 ? pick(9) : 0;
                    both((engine) => engine.setValue(sheet, row, column, value));
                } else if (kind < 6) {
                    const column = pick(9);
                    both((engine) => engine.clear(sheet, row, column));
                } else if (kind < 9) {
                    const column = pick(9);
                    const text = sheet === 's1' ? LOOSE[pick(LOOSE.length)] : TWO[pick(TWO.length)];
                    both((engine) => engine.setFormula(sheet, row, column, text));
                } else if (kind < 10) {
                    const column = 1 + pick(5);
                    const text = FILLS[pick(FILLS.length)];
                    const top = pick(3) === 0 ? pick(SIZE) : 0;
                    both((engine) => engine.fillFormula('s1', top, column, SIZE - 1, column, text));
                } else if (kind < 12) {
                    const insert = pick(2) === 0;
                    const last = row + pick(3);
                    const rows = pick(12) > 0;
                    const first = rows ? row : pick(12);
                    const spans: [number, number][] = [[first, rows ? last : first]];
                    both((engine) => engine.editLines({ sheet, rows, spans, insert }));
                } else if (kind < 13) {
                    held.now += 1;
                    both((engine) => engine.setClock(held.now, held.seed));
                } else if (kind < 15) {
                    const hidden = pick(3) === 0 ? [] : [row, row + pick(4)];
                    both((engine) => engine.setRowsOut(sheet, hidden, []));
                    for (const tab of held.tabs) if (tab.id === sheet) tab.hidden = hidden;
                } else if (kind < 17) {
                    const move = {
                        fromSheet: sheet,
                        row,
                        column: pick(9),
                        rows: 1 + pick(6),
                        columns: 1 + pick(3),
                        toSheet: pick(5) === 0 ? 's2' : sheet,
                        toRow: pick(SIZE),
                        toColumn: pick(9),
                    };
                    both((engine) => engine.moveCells(move));
                } else if (kind < 18 && pick(3) === 0) {
                    held.tabs.reverse();
                    const place = held.tabs.findIndex((tab) => tab.id === 's2');
                    both((engine) => engine.moveSheet('s2', place));
                } else if (kind < 22) ask();
                else if (capped.recalc(CAPS[pick(CAPS.length)]).stopped) stoppedPasses += 1;
                if (pick(8) > 0) continue;
                const cap = CAPS[pick(CAPS.length)];
                while (capped.recalc(cap).stopped) {
                    stoppedPasses += 1;
                    if (pick(3) === 0) ask();
                }
                ask();
                whole.recalc(ALL);
                const cells = cellsOf(capped, ids);
                expect([seed, step, cells]).toEqual([seed, step, cellsOf(whole, ids)]);
                expect([seed, step, cells]).toEqual([seed, step, cellsOf(fresh(capped, held), ids)]);
                compared += 1;
            }
        }
        expect(stoppedPasses).toBeGreaterThan(40_000);
        expect(asked).toBeGreaterThan(200_000);
        expect(pendingAsks).toBeGreaterThan(150_000);
        expect(compared).toBeGreaterThan(800);
    });
});
