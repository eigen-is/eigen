import { describe, expect, test } from 'bun:test';
import { Engine } from '../../index';
import { parseStored, sheetEdit, transformLines } from '../../text';

const BLOCKS = 1000;
const NO_CAP = Number.MAX_SAFE_INTEGER;
// A sum of 4,000 terms with no reference, near the longest a formula may be, and one with a single reference far up
// the sheet.
const LONG = `=1${'+1'.repeat(4000)}`;
const READING = `${LONG}+R1C5`;

// One formula on every other row of a column: each row is a block of its own.
function engineOf(text: string, blocks = BLOCKS): Engine {
    const engine = new Engine(
        [
            {
                id: 's1',
                name: 'Sheet1',
                cells: (cell) => {
                    for (let block = 0; block < blocks; block += 1) cell(2 * block, 0, null, text);
                },
            },
            { id: 's2', name: 'Sheet2', cells: () => {} },
        ],
        45_000,
        1,
        false,
    );
    engine.recalc(NO_CAP);
    return engine;
}

function least(rounds: number, run: () => void): number {
    let best = Number.POSITIVE_INFINITY;
    for (let round = 0; round < rounds; round += 1) {
        const start = performance.now();
        run();
        best = Math.min(best, performance.now() - start);
    }
    return best;
}

// What one walk of the formula's tree costs here and now: the plan of an edit that reaches none of its references
// must cost far less than a walk per block, whatever the machine's load.
function walk(text: string): number {
    const tree = parseStored(text);
    if ('reason' in tree) throw new Error(tree.reason);
    return least(5, () =>
        transformLines(tree, sheetEdit({ insert: true, spans: [[0, 0]], sheet: 's2', rows: true }), 's1', 0),
    );
}

describe('a structural edit does not walk a formula it changes no reference of', () => {
    test.each([
        ['no reference', LONG],
        ['a reference above the edit', READING],
    ])('rows inserted and deleted below a thousand blocks of a long formula with %s', (_, text) => {
        const engine = engineOf(text);
        const budget = (walk(text) * BLOCKS) / 8;
        let insert = false;
        const edit = least(4, () => {
            insert = !insert;
            expect(
                engine.editLines({ insert, spans: [[2 * BLOCKS + 10, 2 * BLOCKS + 10]], sheet: 's1', rows: true })
                    .rewrites,
            ).toEqual([]);
        });
        expect(edit).toBeLessThan(budget);
        expect(engine.formulaOf('s1', 2 * BLOCKS - 2, 0)).toBe(text);
    });

    test('a cell moved beside a thousand blocks of a long formula', () => {
        const engine = engineOf(READING);
        const budget = (walk(READING) * BLOCKS) / 8;
        let column = 7;
        const edit = least(4, () => {
            const toColumn = column === 7 ? 8 : 7;
            const move = { fromSheet: 's1', row: 3, column, rows: 1, columns: 1, toSheet: 's1', toRow: 3, toColumn };
            expect(engine.moveCells(move).rewrites).toEqual([]);
            column = toColumn;
        });
        expect(edit).toBeLessThan(budget);
    });

    test('the edit that reaches the reference rewrites every block', () => {
        const engine = engineOf(READING, 3);
        expect(engine.editLines({ insert: true, spans: [[0, 0]], sheet: 's1', rows: true }).rewrites).toHaveLength(3);
        expect([1, 3, 5].map((row) => engine.formulaOf('s1', row, 0))).toEqual(Array(3).fill(`${LONG}+R2C5`));
    });
});
