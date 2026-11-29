import { describe, expect, spyOn, test } from 'bun:test';
import * as leaves from '../../edit/leaves';
import { Engine } from '../../index';
import * as printer from '../../text/printer';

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

// The walks of a formula's whole tree and the prints of its stored text that `run` makes, which an edit reaching none
// of its references needs none of.
function work(run: () => void): { walks: number; prints: number } {
    const walk = spyOn(leaves, 'mapLeaves');
    const key = spyOn(printer, 'storedKey');
    const print = spyOn(printer, 'printStored');
    try {
        run();
        return { walks: walk.mock.calls.length, prints: key.mock.calls.length + print.mock.calls.length };
    } finally {
        walk.mockRestore();
        key.mockRestore();
        print.mockRestore();
    }
}

describe('a structural edit does not walk a formula it changes no reference of', () => {
    test.each([
        ['no reference', LONG],
        ['a reference above the edit', READING],
    ])('rows inserted and deleted below a thousand blocks of a long formula with %s', (_, text) => {
        const engine = engineOf(text);
        const edits = work(() => {
            for (const insert of [true, false]) {
                expect(
                    engine.editLines({ insert, spans: [[2 * BLOCKS + 10, 2 * BLOCKS + 10]], sheet: 's1', rows: true })
                        .rewrites,
                ).toEqual([]);
            }
        });
        expect(engine.formulaOf('s1', 2 * BLOCKS - 2, 0)).toBe(text);
        expect(edits).toEqual({ walks: 0, prints: 0 });
    });

    test('a cell moved beside a thousand blocks of a long formula', () => {
        const engine = engineOf(READING);
        const moves = work(() => {
            for (const [column, toColumn] of [
                [7, 8],
                [8, 7],
            ]) {
                const move = {
                    fromSheet: 's1',
                    row: 3,
                    column,
                    rows: 1,
                    columns: 1,
                    toSheet: 's1',
                    toRow: 3,
                    toColumn,
                };
                expect(engine.moveCells(move).rewrites).toEqual([]);
            }
        });
        expect(moves).toEqual({ walks: 0, prints: 0 });
    });

    test('the edit that reaches the reference rewrites every block', () => {
        const engine = engineOf(READING, 3);
        const { walks, prints } = work(() => {
            const { rewrites } = engine.editLines({ insert: true, spans: [[0, 0]], sheet: 's1', rows: true });
            expect(rewrites).toHaveLength(3);
        });
        expect(walks).toBeGreaterThan(0);
        expect(prints).toBeGreaterThan(0);
        expect([1, 3, 5].map((row) => engine.formulaOf('s1', row, 0))).toEqual(Array(3).fill(`${LONG}+R2C5`));
    });
});
