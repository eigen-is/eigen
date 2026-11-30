import { describe, expect, test } from 'bun:test';
import { Walk } from '../../eval/walk';
import type { Literal, SheetSource } from '../../index';
import { DIV0, Engine } from '../../index';
import { Recalc } from '../../recalc/recalc';
import type { Reference } from '../../values/value';
import { oneSpan } from '../edit/support';
import { random } from '../store/support';
import { pendingAt } from './support';

// An ask of a formula that aggregates a fixed range goes on from what the last ask or pass found in it, as a stored
// formula does within a pass, and is never stale: whatever was written, edited or half computed in between, it
// answers what the same text asked with no carry does, and what the text stored in a cell computes.

const ALL = Number.POSITIVE_INFINITY;

const ROWS = 2_000;

// The cells the walks hand out and the rows the recalc settles for the formulas they read, while `run` runs: of a
// whole column the rows that hold a cell.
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
        read += Math.max(0, Math.min(area.bottom, ROWS - 1) - area.top + 1) * (area.right - area.left + 1);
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

// `ROWS` numbers in column A and in column B of s1, and a second sheet with a few.
function numbers(): Engine {
    const engine = new Engine(
        [
            {
                id: 's1',
                name: 'Sheet1',
                cells: (cell) => {
                    for (let row = 0; row < ROWS; row += 1) {
                        cell(row, 0, (row % 10) + 1, null);
                        cell(row, 1, row % 3, null);
                    }
                },
            },
            {
                id: 's2',
                name: 'Sheet2',
                cells: (cell) => {
                    for (let row = 0; row < 10; row += 1) cell(row, 0, 100, null);
                },
            },
        ],
        0,
        0,
        false,
    );
    engine.recalc(ALL);
    return engine;
}

describe('the asks of one screen read a fixed range about once', () => {
    const SHAPES = [
        '=RC1>AVERAGE(R1C1:R2000C1)',
        '=RC1=MAX(R1C1:R2000C1)',
        '=RC1=MIN(R1C1:R2000C1)',
        '=SUM(R1C1:R2000C1)>RC1',
        '=COUNT(R1C1:R2000C2)>RC1',
        '=COUNTA(C1:C2)>RC1',
        '=SUM(C1:C1)/COUNT(C1:C1)>RC1',
        '=SUBTOTAL(109,R1C1:R2000C1)>RC1',
        '=SUM(R1C1:R2000C1)-SUM(R1C2:R2000C2)',
    ];
    for (const shape of SHAPES) {
        test(`${shape} asked at 800 cells`, () => {
            const engine = numbers();
            const ask = engine.compile('s1', shape);
            const screen = () => {
                for (let row = 0; row < 800; row += 1) ask(row, 3);
            };
            expect(work(screen)).toBeLessThan(8 * ROWS);
            // A write starts the range over, once for the screen.
            engine.setValue('s1', 5, 0, 77);
            expect(work(screen)).toBeLessThan(8 * ROWS);
            engine.recalc(ALL);
            expect(work(screen)).toBeLessThan(8 * ROWS);
        });
    }

    test('a text of hundreds of sums of one range, as many as it holds, reads it once', () => {
        const engine = numbers();
        const terms = Array.from({ length: 450 }, () => 'SUM(R1C1:R2000C1)');
        const ask = engine.compile('s1', `=${terms.join('+')}`);
        expect(work(() => expect(ask(0, 3)).toBe(450 * 11_000))).toBeLessThan(8 * ROWS);
    });

    // An ask reads a formula still to be computed as it is, so it never takes a pass's carry, nor a pass an ask's.
    test('an ask goes on from what an earlier ask found, never from a pass, nor a pass from an ask', () => {
        const engine = numbers();
        engine.setFormula('s1', 0, 5, '=SUM(R1C1:R2000C1)');
        engine.setValue('s1', 0, 0, 2);
        engine.recalc(ALL);
        const ask = engine.compile('s1', '=SUM(R1C1:R2000C1)');
        const other = engine.compile('s1', '=SUM(R1C1:R2000C1)>RC1');
        expect(work(() => expect(ask(3, 3)).toBe(11_001))).toBe(2 * ROWS);
        expect(work(() => expect(other(4, 3)).toBe(true))).toBeLessThan(ROWS / 2);
        engine.setValue('s1', 0, 0, 3);
        expect(ask(3, 3)).toBe(11_002);
        engine.recalc(ALL);
        expect(engine.valueOf('s1', 0, 5)).toBe(11_002);
    });

    test('a screen asked between the passes of a capped run, over values and over formulas still to compute', () => {
        const engine = numbers();
        engine.fillFormula('s1', 0, 2, ROWS - 1, 2, '=SUM(R1C1:RC1)');
        engine.recalc(ALL);
        engine.setValue('s1', 0, 0, 50);
        const values = engine.compile('s1', '=RC1>AVERAGE(R1C1:R2000C1)');
        const pending = engine.compile('s1', '=RC3>AVERAGE(R1C3:R2000C3)');
        const screen = (ask: (row: number, column: number) => unknown) => () => {
            for (let row = 0; row < 800; row += 1) ask(row, 3);
        };
        for (let pass = 0; pass < 20; pass += 1) {
            expect(engine.recalc(16).stopped).toBe(true);
            expect(work(screen(values))).toBeLessThan(8 * ROWS);
            expect(work(screen(pending))).toBeLessThan(8 * ROWS);
        }
    });
});

describe('an ask is never stale', () => {
    const SUM = '=SUM(R1C1:R2000C1)';

    test('a write into the range between two asks of one cell', () => {
        const engine = numbers();
        const ask = engine.compile('s1', SUM);
        expect(ask(4, 3)).toBe(11_000);
        engine.setValue('s1', 9, 0, 1_010);
        expect(ask(4, 3)).toBe(12_000);
        engine.clear('s1', 9, 0);
        expect(ask(4, 3)).toBe(10_990);
        engine.setValue('s1', 9, 0, DIV0);
        expect(ask(4, 3)).toBe(DIV0);
        engine.setValue('s1', 9, 0, 'text');
        expect(ask(4, 3)).toBe(10_990);
    });

    test('a formula written into the range holds no value until a pass computes it', () => {
        const engine = numbers();
        const ask = engine.compile('s1', SUM);
        expect(ask(4, 3)).toBe(11_000);
        engine.setFormula('s1', 9, 0, '=1000+10');
        expect(pendingAt(engine, 's1', 9, 0)).toBe(true);
        expect(ask(4, 3)).toBe(10_990);
        engine.recalc(ALL);
        expect(ask(4, 3)).toBe(12_000);
        engine.fillFormula('s1', 0, 0, 9, 0, '=R[10]C*0');
        engine.recalc(ALL);
        expect(ask(4, 3)).toBe(10_945);
    });

    test('rows and columns inserted and deleted under the range', () => {
        const engine = numbers();
        const ask = engine.compile('s1', SUM);
        expect(ask(4, 3)).toBe(11_000);
        engine.editLines({ insert: true, spans: [[0, 9]], sheet: 's1', rows: true });
        expect(ask(4, 3)).toBe(11_000 - 55);
        engine.editLines({ insert: false, spans: [[0, 19]], sheet: 's1', rows: true });
        expect(ask(4, 3)).toBe(11_000 - 55);
        engine.editLines({ insert: false, spans: [[0, 0]], sheet: 's1', rows: false });
        expect(ask(4, 3)).toBe(1_990);
        engine.editLines({ insert: true, spans: [[0, 0]], sheet: 's1', rows: false });
        expect(ask(4, 3)).toBe(0);
    });

    test('a block moved into the range', () => {
        const engine = numbers();
        const ask = engine.compile('s1', SUM);
        expect(ask(4, 3)).toBe(11_000);
        engine.moveCells({
            fromSheet: 's2',
            row: 0,
            column: 0,
            rows: 10,
            columns: 1,
            toSheet: 's1',
            toRow: 0,
            toColumn: 0,
        });
        expect(ask(4, 3)).toBe(11_000 - 55 + 1_000);
    });

    test('a sheet added, moved or removed before the one the range is on', () => {
        const engine = numbers();
        const ask = engine.compile('s1', SUM);
        const other = engine.compile('s1', '=SUM([s2]!R1C1:R2000C1)');
        expect([ask(4, 3), other(4, 3)]).toEqual([11_000, 1_000]);
        const added: SheetSource = { id: 's0', name: 'First', cells: (cell) => cell(0, 0, 5, null) };
        engine.addSheet(added, 0);
        expect([ask(4, 3), other(4, 3)]).toEqual([11_000, 1_000]);
        engine.moveSheet('s2', 0);
        expect([ask(4, 3), other(4, 3)]).toEqual([11_000, 1_000]);
        engine.removeSheet('s0');
        expect([ask(4, 3), other(4, 3)]).toEqual([11_000, 1_000]);
        engine.removeSheet('s2');
        expect([ask(4, 3), shown(other(4, 3))]).toEqual([11_000, '#REF!']);
        engine.addSheet({ id: 's2', name: 'Back', cells: (cell) => cell(0, 0, 9, null) }, 0);
        expect([ask(4, 3), other(4, 3)]).toEqual([11_000, 9]);
    });

    test('a sheet that takes the name a text was typed with', () => {
        const engine = numbers();
        const ask = engine.compile('s1', "=SUM('Later'!R1C1:R2000C1)");
        expect(shown(ask(4, 3))).toBe('#REF!');
        engine.renameSheet('s2', 'Later');
        expect(ask(4, 3)).toBe(1_000);
        engine.renameSheet('s2', 'Sheet2');
        engine.renameSheet('s1', 'Later');
        expect(ask(4, 3)).toBe(11_000);
    });

    test('the rows a sheet hides', () => {
        const engine = numbers();
        const ask = engine.compile('s1', '=SUBTOTAL(109,R1C1:R2000C1)');
        expect(ask(4, 3)).toBe(11_000);
        engine.setRowsOut('s1', [0, 9], []);
        expect(ask(4, 3)).toBe(11_000 - 55);
        engine.setRowsOut('s1', [], [0, 19]);
        expect(ask(4, 3)).toBe(11_000 - 110);
    });

    test('between the passes of a capped run', () => {
        const engine = numbers();
        engine.fillFormula('s1', 0, 0, ROWS - 1, 0, '=RC2+1');
        const ask = engine.compile('s1', SUM);
        const plain = engine.compile('s1', '=SUM(R[-4]C1:R[1995]C1)');
        let passes = 0;
        for (let stopped = true; stopped; passes += 1) {
            expect(ask(4, 3)).toBe(plain(4, 3));
            stopped = engine.recalc(17).stopped;
        }
        expect(passes).toBeGreaterThan(100);
        expect(ask(4, 3)).toBe(ROWS + 1_999);
    });
});

// The law's books: sheets of a few rows, values in every column and formulas in some, and texts of aggregates over
// ranges whose top or bottom row stays put. `twin` is the same text with every row written from the asked cell, which
// takes no carry: what an ask answered before it took one.
const SIZE = 24;
const WIDTH = 4;
const SCRATCH = 200;
const FUNCTIONS = ['SUM(', 'AVERAGE(', 'MAX(', 'MIN(', 'COUNT(', 'COUNTA(', 'SUBTOTAL(109,', 'SUBTOTAL(104,'];

type Rule = { readonly text: string; readonly twin: (row: number) => string; readonly reads: readonly string[] };
type Held = { id: string; name: string; hidden: number[] };

function ruleOf(pick: (n: number) => number): Rule {
    const reads: string[] = [];
    const range = (): [string, (row: number) => string] => {
        const id = ['s1', 's1', 's2', 's3'][pick(4)];
        const sheet = id === 's1' && pick(2) === 0 ? '' : `[${id}]!`;
        const left = 1 + pick(WIDTH);
        const right = left + (pick(3) === 0 ? 1 : 0);
        for (let c = left; c <= right; c += 1) reads.push(`${id}:${c - 1}`);
        const top = 1 + pick(SIZE);
        const bottom = top + pick(SIZE);
        const relative = (line: number) => (row: number) => `R[${line - 1 - row}]`;
        switch (pick(4)) {
            case 0:
                return [`${sheet}C${left}:C${right}`, (row) => `${sheet}R[${-row}]C${left}:R[${5_000 - row}]C${right}`];
            case 1:
                return [
                    `${sheet}R${top}C${left}:RC${right}`,
                    (row) => `${sheet}${relative(top)(row)}C${left}:RC${right}`,
                ];
            case 2:
                return [
                    `${sheet}RC${left}:R${bottom}C${right}`,
                    (row) => `${sheet}RC${left}:${relative(bottom)(row)}C${right}`,
                ];
            default:
                return [
                    `${sheet}R${top}C${left}:R${bottom}C${right}`,
                    (row) => `${sheet}${relative(top)(row)}C${left}:${relative(bottom)(row)}C${right}`,
                ];
        }
    };
    const call = (): [string, (row: number) => string] => {
        const name = FUNCTIONS[pick(FUNCTIONS.length)];
        const [fixed, moving] = range();
        return [`${name}${fixed})`, (row) => `${name}${moving(row)})`];
    };
    const [a, twinA] = call();
    const [b, twinB] = call();
    reads.push('s1:0');
    switch (pick(5)) {
        case 0:
            return { text: `=RC1>${a}`, twin: (row) => `=RC1>${twinA(row)}`, reads };
        case 1:
            return { text: `=${a}-${b}`, twin: (row) => `=${twinA(row)}-${twinB(row)}`, reads };
        case 2:
            return {
                text: `=IFERROR(${a},"e")&${b}`,
                twin: (row) => `=IFERROR(${twinA(row)},"e")&${twinB(row)}`,
                reads,
            };
        case 3:
            return { text: `=${a}+${a}*${b}`, twin: (row) => `=${twinA(row)}+${twinA(row)}*${twinB(row)}`, reads };
        default:
            return { text: `=${a}`, twin: (row) => `=${twinA(row)}`, reads };
    }
}

function lawSheet(id: string, name: string, pick: (n: number) => number): SheetSource {
    const cells: [number, number, Literal | null, string | null][] = [];
    const formulas = ['=RC1*2', '=R[-1]C+1', '=SUM(R1C1:RC1)', '=RC[-1]+[s2]!RC1', '=MAX(C1:C2)', '=SUM(R1C4:R[-1]C4)'];
    for (let row = 0; row < SIZE; row += 1) {
        for (let column = 0; column < WIDTH; column += 1) {
            const kind = pick(column < 2 ? 8 : 3);
            if (kind === 0) continue;
            if (column >= 2 && kind === 1) cells.push([row, column, null, formulas[pick(formulas.length)]]);
            else cells.push([row, column, [pick(10), pick(100) / 4, -pick(9), 'a', '7', true, DIV0][pick(7)], null]);
        }
    }
    return {
        id,
        name,
        cells: (cell) => {
            for (const entry of cells) cell(...entry);
        },
    };
}

// The workbook an engine holds as a fresh one, never computed, with `texts` written in cells no range reads.
function copyOf(engine: Engine, held: readonly Held[], texts: readonly [number, number, string][]): Engine {
    const copy = new Engine(
        held.map(({ id, name, hidden }) => ({
            id,
            name,
            hidden,
            cells: (cell) =>
                engine.cells(id, (row, column, value, formula) =>
                    cell(row, column, formula === null ? value : null, formula),
                ),
        })),
        0,
        0,
        false,
    );
    for (const [row, column, text] of texts) copy.setFormula('s1', row, column, text);
    copy.recalc(ALL);
    return copy;
}

describe('the law of asks that carry', () => {
    test('every ask is what the text asked with no carry answers, and what the text stored in a cell computes', () => {
        let asked = 0;
        let stored = 0;
        let unsettled = 0;
        for (let seed = 1; seed <= 40; seed += 1) {
            const next = random(seed);
            const pick = (n: number) => Math.floor(next() * n);
            const held: Held[] = [
                { id: 's1', name: 'One', hidden: [] },
                { id: 's2', name: 'Two', hidden: [] },
            ];
            const engine = new Engine(
                held.map(({ id, name }) => lawSheet(id, name, pick)),
                0,
                0,
                false,
            );
            const rules = Array.from({ length: 6 }, () => ruleOf(pick));
            const asks = rules.map((rule) => engine.compile('s1', rule.text));
            const check = (step: string) => {
                // The columns that hold a formula: a text that reads none of them reads no value a pass is still to
                // compute, so it is compared with the stored text while the engine is not settled too.
                const computed = new Set<string>();
                for (const { id } of held) {
                    engine.cells(id, (_row, column, _value, formula) => {
                        if (formula !== null) computed.add(`${id}:${column}`);
                    });
                }
                const settled = engine.settled();
                const texts: [number, number, string][] = [];
                const answers: unknown[] = [];
                for (let r = 0; r < rules.length; r += 1) {
                    const rule = rules[r];
                    const row = pick(SIZE + 3);
                    for (const at of [row, row, pick(SIZE + 3)]) {
                        const answer = shown(asks[r](at, SCRATCH + r));
                        const plain = shown(engine.compile('s1', rule.twin(at))(at, SCRATCH + r));
                        expect([seed, step, rule.text, at, answer]).toEqual([seed, step, rule.text, at, plain]);
                        asked += 1;
                        if (!settled) unsettled += 1;
                        if (settled || !rule.reads.some((read) => computed.has(read))) {
                            texts.push([at, SCRATCH + r, rule.text]);
                            answers.push(answer);
                        }
                    }
                }
                const copy = copyOf(engine, held, texts);
                for (let i = 0; i < texts.length; i += 1) {
                    const [row, column, text] = texts[i];
                    const value = shown(copy.valueOf('s1', row, column));
                    expect([seed, step, text, row, answers[i]]).toEqual([seed, step, text, row, value]);
                    stored += 1;
                }
            };
            check('load');
            for (let step = 0; step < 40; step += 1) {
                const sheet = held[pick(held.length)];
                const row = pick(SIZE);
                const column = pick(WIDTH);
                const kind = pick(16);
                let name = 'write';
                if (kind < 4)
                    engine.setValue(sheet.id, row, column, [pick(10), pick(100) / 4, 'b', false, DIV0][pick(5)]);
                else if (kind < 6) {
                    name = 'clear';
                    engine.clear(sheet.id, row, column);
                } else if (kind < 8) {
                    name = 'formula';
                    const text = ['=RC1*3', '=SUM(R1C2:RC2)', '=R[1]C', '=COUNT(C1:C1)+ROW()', '=SUM(R1C3:RC4)'][
                        pick(5)
                    ];
                    engine.fillFormula(sheet.id, row, column, row + pick(3), column, text);
                } else if (kind < 11) {
                    name = 'lines';
                    const rows = pick(3) > 0;
                    const edit = {
                        insert: pick(2) === 0,
                        spans: oneSpan(pick(rows ? SIZE : WIDTH), 1 + pick(2)),
                        sheet: sheet.id,
                        rows,
                    };
                    engine.editLines(edit);
                } else if (kind === 11) {
                    name = 'sheet';
                    const at = held.findIndex(({ id }) => id !== 's1' && pick(2) === 0);
                    const missing = ['s2', 's3'].find((id) => held.every((other) => other.id !== id));
                    if (missing !== undefined) {
                        const place = pick(held.length + 1);
                        const added = `Added ${seed} ${step}`;
                        engine.addSheet(lawSheet(missing, added, pick), place);
                        held.splice(place, 0, { id: missing, name: added, hidden: [] });
                    } else if (at >= 0) {
                        engine.removeSheet(held[at].id);
                        held.splice(at, 1);
                    }
                } else if (kind === 12) {
                    name = 'rename';
                    sheet.name = `Renamed ${seed} ${step}`;
                    engine.renameSheet(sheet.id, sheet.name);
                } else if (kind === 13) {
                    name = 'move';
                    const from = held.indexOf(sheet);
                    const place = pick(held.length);
                    engine.moveSheet(sheet.id, place);
                    held.splice(place, 0, ...held.splice(from, 1));
                } else if (kind === 14) {
                    name = 'rows out';
                    sheet.hidden = pick(3) === 0 ? [] : [row, row + pick(5)];
                    engine.setRowsOut(sheet.id, sheet.hidden, []);
                } else {
                    name = 'block';
                    for (let below = 0; below < 6; below += 1) engine.setValue(sheet.id, row + below, column, below);
                }
                check(`${step} ${name}`);
                if (pick(3) > 0) {
                    const cap = [1, 3, 17, 200][pick(4)];
                    for (let stopped = true; stopped; ) {
                        stopped = engine.recalc(cap).stopped;
                        check(`${step} ${name}, a pass of ${cap}`);
                    }
                }
            }
        }
        expect(asked).toBeGreaterThan(20_000);
        expect(stored).toBeGreaterThan(asked / 3);
        expect(unsettled).toBeGreaterThan(asked / 20);
    }, 120_000);
});
