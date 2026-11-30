import { expect, test } from 'bun:test';
import type { Literal, SheetSource } from '../../index';
import { Engine } from '../../index';
import { random, spanFault } from '../store/support';

// The law of a column with more pending rows apart than it keeps spans: a formula on every other row of the first
// column of each sheet. After bursts of writes in random order, fills, clears, line edits of many spans, moves across
// sheets, asks between capped passes and every capped pass, every pending row lies in a span of its column; and once
// settled the engine holds what a fresh load of its cells computes.

const ROWS = 400;
const COLUMNS = 4;
const SPANS = 128;
const CAPS = [1, 2, 5, 16, 200];
const FORMULAS = [
    '=R[-1]C+1',
    '=R[-2]C*2',
    '=SUM(R1C:R[-1]C)+1',
    '=RC[-1]*2',
    '=R[1]C+1',
    '=[s2]!RC+1',
    '=SUM(R[1]C:R[40]C)',
    '=SUM(C[1])',
    '=COUNT(R[-3]C:R[3]C[1])',
    '=VLOOKUP(R[-1]C,R1C[-1]:R200C,1,FALSE)',
    '=INDEX(C[-1],ROW()+3)',
    '=SUBTOTAL(109,R1C1:R50C3)',
];
const IDS = ['s1', 's2'];

function runLaw(seed: number, steps: number) {
    const next = random(seed);
    const pick = (n: number) => Math.floor(next() * n);
    const literal = (): Literal => [1, 2, 3, 2.5, 'x', true][pick(6)];
    const content = (id: string): SheetSource => {
        const cells: [number, number, Literal | null, string | null][] = [];
        const seen = new Set<number>();
        for (let row = 0; row < ROWS; row += 1) {
            seen.add(row * 100);
            cells.push(row % 2 === 0 ? [row, 0, null, '=R[-1]C+1'] : [row, 0, row, null]);
        }
        for (let i = 0; i < ROWS / 2; i += 1) {
            const row = pick(ROWS);
            const c = 1 + pick(COLUMNS - 1);
            if (seen.has(row * 100 + c)) continue;
            seen.add(row * 100 + c);
            const formula = pick(3) === 0 ? null : FORMULAS[pick(FORMULAS.length)];
            cells.push([row, c, formula === null ? literal() : null, formula]);
        }
        return {
            id,
            name: id,
            cells: (cell) => {
                for (const args of cells) cell(...args);
            },
        };
    };
    const engine = new Engine(IDS.map(content), 45000, 1, false);
    const counts = { compared: 0, stopped: 0, full: 0 };

    const bounded = (what: string) => {
        for (const sheet of engine['calc']['workbook'].sheets) {
            sheet.columns.forEach((column, c) => {
                const fault = spanFault(column);
                if (fault !== null) throw new Error(`seed ${seed}, after ${what}: ${sheet.id} column ${c}: ${fault}`);
                if (column['flagged'].length === 2 * SPANS) counts.full += 1;
            });
        }
    };
    const settle = (what: string) => {
        const cap = CAPS[pick(CAPS.length)];
        while (engine.recalc(cap).stopped) {
            counts.stopped += 1;
            bounded(`${what}, a pass of ${cap}`);
            if (pick(4) === 0) engine.compile(IDS[0], FORMULAS[pick(FORMULAS.length)])(pick(ROWS), pick(COLUMNS));
        }
        const fresh = new Engine(
            IDS.map((id) => ({ id, name: id, cells: (cell) => engine.cells(id, cell) })),
            45000,
            1,
            false,
        );
        fresh.recalc(Number.POSITIVE_INFINITY);
        for (const id of IDS) {
            for (let row = 0; row < ROWS + 50; row += 1) {
                for (let c = 0; c <= COLUMNS; c += 1) {
                    expect(`${what}: ${id} ${row},${c} ${JSON.stringify(engine.valueOf(id, row, c))}`).toBe(
                        `${what}: ${id} ${row},${c} ${JSON.stringify(fresh.valueOf(id, row, c))}`,
                    );
                }
            }
        }
        counts.compared += 1;
    };

    for (let step = 0; step < steps; step += 1) {
        const id = IDS[pick(IDS.length)];
        const row = pick(ROWS);
        const c = pick(COLUMNS);
        const drawn = pick(9);
        let what = '';
        if (drawn === 0) {
            // Writes down the first column that flag the formulas under them in random order.
            for (let k = 0; k < 1 + pick(60); k += 1) engine.setValue(id, 1 + 2 * pick(ROWS / 2 - 1), 0, pick(9));
            what = 'a burst of values';
        } else if (drawn === 1) {
            const text = FORMULAS[pick(FORMULAS.length)];
            engine.fillFormula(id, row, c, Math.min(ROWS, row + pick(30)), Math.min(COLUMNS, c + pick(2)), text);
            what = `a fill of ${text}`;
        } else if (drawn === 2) {
            engine.clear(id, row, c);
            what = 'a clear';
        } else if (drawn === 3) {
            const spans: [number, number][] = [];
            let at = pick(ROWS);
            for (let k = 0; k < 1 + pick(4); k += 1) {
                const lines = 1 + pick(5);
                spans.push([at, at + lines - 1]);
                at += lines + 1 + pick(20);
            }
            engine.editLines({ insert: pick(2) === 0, spans, sheet: id, rows: pick(4) > 0 });
            what = `a line edit ${JSON.stringify(spans)}`;
        } else if (drawn === 4) {
            const move = {
                fromSheet: id,
                row,
                column: c,
                rows: 1 + pick(40),
                columns: 1 + pick(2),
                toSheet: IDS[pick(IDS.length)],
                toRow: pick(ROWS),
                toColumn: pick(COLUMNS),
            };
            engine.moveCells(move);
            what = `a move ${JSON.stringify(move)}`;
        } else if (drawn < 7) {
            const cap = CAPS[pick(CAPS.length)];
            if (engine.recalc(cap).stopped) counts.stopped += 1;
            what = `a pass of ${cap}`;
        } else if (drawn === 7) {
            engine.compile(id, FORMULAS[pick(FORMULAS.length)])(row, c);
            what = 'an ask';
        } else {
            settle('a settle');
            what = 'a settle';
        }
        bounded(what);
    }
    settle('the end');
    return counts;
}

test('every pending row lies in a span when a column has more apart than spans, and a fresh load agrees', () => {
    const totals = { compared: 0, stopped: 0, full: 0 };
    for (let seed = 1; seed <= 60; seed += 1) {
        const counts = runLaw(seed, 60);
        totals.compared += counts.compared;
        totals.stopped += counts.stopped;
        totals.full += counts.full;
    }
    console.log(JSON.stringify(totals));
    expect(totals.compared).toBeGreaterThan(400);
    expect(totals.stopped).toBeGreaterThan(15000);
    expect(totals.full).toBeGreaterThan(4000);
}, 120_000);
