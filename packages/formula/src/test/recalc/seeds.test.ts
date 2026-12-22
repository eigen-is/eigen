import { describe, expect, test } from 'bun:test';
import { costRatio } from '../../../../lib/src/test/cost-ratio';
import { Engine } from '../../index';
import type { TestCell } from '../store/support';
import { source } from '../store/support';

// A seed of a recalc is a cell, not a write: cells written again and again, or in no order, flag the formulas that
// the same cells written once flag, and the recalc costs no more than a few times as much, where a seed per write
// costs the readers of a cell once for every write. A formula loaded with the text 'kept' shows anything else once
// it was computed.

const KEPT = 'kept';
const ROWS = 20000;

// Numbers down A, and on every row a formula in B that reads the number beside it and one in C that reads A1.
const CELLS: TestCell[] = [];
for (let row = 0; row < ROWS; row += 1)
    CELLS.push([row, 0, row], [row, 1, KEPT, '=RC[-1]+1'], [row, 2, KEPT, '=R1C1+1']);

const engineOf = () => new Engine([source('s', CELLS)], 0, 0, true);

function write(engine: Engine, rows: readonly number[], value: number): void {
    for (const row of rows) engine.setValue('s', row, 0, value);
}

// The formulas that a recalc computes after the rows of A are written in the order given.
function computedBy(rows: readonly number[]): number[] {
    const engine = engineOf();
    write(engine, rows, 0);
    engine.recalc();
    const computed: number[] = [];
    for (let row = 0; row < ROWS; row += 1) {
        if (engine.valueOf('s', row, 1) !== KEPT) computed.push(row * 2);
        if (engine.valueOf('s', row, 2) !== KEPT) computed.push(row * 2 + 1);
    }
    return computed;
}

// Writes and recalcs a few times over, each time with other numbers.
function recalcs(rows: readonly number[]) {
    const engine = engineOf();
    let value = 0;
    return {
        run: () => {
            for (let i = 0; i < 20; i += 1) {
                value += 1;
                write(engine, rows, value);
                engine.recalc();
            }
        },
    };
}

const WRITES: [string, (k: number) => number[], (k: number) => number[]][] = [
    ['one cell written again and again', () => [0], (k) => new Array<number>(k).fill(0)],
    [
        'the cells of a run written in no order',
        (k) => Array.from({ length: k }, (_, i) => i),
        (k) => Array.from({ length: k }, (_, i) => (i * 7919) % k),
    ],
    [
        'two runs that overlap, written again and again',
        () => [0, 1, 2, 3, 4, 5],
        (k) => Array.from({ length: k }, (_, i) => (i % 4) + (i % 8 < 4 ? 0 : 2)),
    ],
];

describe('a seed is a cell, not a write', () => {
    describe.each([[5000], [20000]])('%i writes', (k) => {
        test.each(WRITES)('%s', async (_name, once, often) => {
            const computed = computedBy(once(k));
            expect(computed.length).toBeGreaterThanOrEqual(ROWS);
            expect(computedBy(often(k))).toEqual(computed);
            const ratio = await costRatio(recalcs(often(k)), recalcs(once(k)));
            expect(ratio).toBeLessThan(5);
        });
    });
});
