import { expect, test } from 'bun:test';
import type { FormulaError, Literal } from '../../index';
import { DIV0, Engine, NA, NAME, VALUE } from '../../index';
import { oneSpan } from '../edit/support';

// A long run by hand: SELECTION_LAW_SEED=7 SELECTION_LAW_BOOKS=2000 bun test ./src/test/eval/selection-law.test.ts
const SEED = Number(process.env['SELECTION_LAW_SEED'] ?? 1);
const BOOKS = Number(process.env['SELECTION_LAW_BOOKS'] ?? 60);

const ALL = Number.POSITIVE_INFINITY;
const S = 's1';
const S2 = 's2';

type Entry = Literal | null;

const POOLS: readonly (readonly Entry[])[] = [
    [1, 2, 3, 'a', 'b', 'A', 'B'],
    [
        ...[1, 2, 0, -0, 0.3, 0.1 + 0.2, 1.0000000000000002, 0.9999999999999999, 1e15, 1e15 + 1, 999999999999999],
        ...[999999999999999.4, 1e-320, 123456789012345.6, 123456789012345.7, 'a', 'A', 'ab', '', '1', '2', ' 1'],
        ...['1e0', '0', '1.0', 'TRUE', 'true', true, false, null, null, NA, DIV0, 'zz', 'a*', '?', '~a', 'ß', 'SS'],
        ...['ss', 'İ', 'i', 'I', 'é', 'É', 'ｅ'],
    ],
    ['x', 'y', 'X', null, null, null, 0, false, ''],
    [5, 5, 5, 6, '5', VALUE],
    [true, false, 1, 0, 'TRUE', null],
    [0, 0, 0, null, null, '', 1],
    [NA, DIV0, NA, null, null, 0, 1, '', false, 'a'],
];

// Formulas a key cell can hold: some read a later key cell, a key or a comparison of a key column.
const KEY_FORMULAS = [
    ...['=R1C8', '=R2C8&""', '=1/0', '=R1C8+1', '=R[1]C', '=R[-1]C', '=R1C5', '=R1C8:R3C8', '=RC[1]', '=R3C8*1'],
    ...['=SUM(--(R1C2:R5C2=R1C6))', '=IF(R1C8=1,"a",1/0)', '=RAND()>0.5', '=UPPER(R2C8)'],
];

// How a comparison of a column is written: `narrow` is the column, `wide` the same cells with the column to their
// right. The law writes every formula twice, and the second time compares the two columns and takes the first.
type Compare = (narrow: string, wide: string, op: '=' | '<>', key: string, keyFirst?: boolean) => string;

const TAKEN: Compare = (narrow, _wide, op, key, keyFirst = false) =>
    keyFirst ? `(${key}${op}${narrow})` : `(${narrow}${op}${key})`;
const PLAIN: Compare = (_narrow, wide, op, key, keyFirst = false) =>
    keyFirst ? `INDEX(${key}${op}${wide},0,1)` : `INDEX(${wide}${op}${key},0,1)`;

function range(rows: number, column: number, top = 1, width = 1): string {
    return `R${top}C${column}:R${top + rows - 1}C${column + width - 1}`;
}

function shapes(n: number, compare: Compare): string[] {
    // One column of `rows` cells compared with a key.
    const is = (column: number, key: string, rows = n, top = 1, sheet = '') =>
        compare(sheet + range(rows, column, top), sheet + range(rows, column, top, 2), '=', key);
    const isNot = (column: number, key: string, rows = n, top = 1, sheet = '') =>
        compare(sheet + range(rows, column, top), sheet + range(rows, column, top, 2), '<>', key);
    const keyIs = (key: string, column: number) => compare(range(n, column), range(n, column, 1, 2), '=', key, true);
    const keyIsNot = (key: string, column: number) =>
        compare(range(n, column), range(n, column, 1, 2), '<>', key, true);
    const a = range(n, 1);
    const wideA = range(n, 1, 1, 2);
    const v = range(n, 3);
    const e = 'RC5';
    const f = 'RC6';
    const p = `${is(1, e)}*${is(2, f)}`;
    return [
        `=LOOKUP(2,1/(${p}),${v})`,
        `=MATCH(1,${p},0)`,
        `=MATCH(1,${p},1)`,
        `=MATCH(1,${p},-1)`,
        `=XMATCH(1,${p},0,-1)`,
        `=MATCH(TRUE,${is(1, e)},0)`,
        `=INDEX(${v},MATCH(1,${p},0))`,
        `=XLOOKUP(1,${p},${v},"none",0,-1)`,
        `=XLOOKUP(1,${p},${v},"none",-1,2)`,
        `=XLOOKUP(TRUE,${is(1, e)},${v},,0,-2)`,
        `=SUM(SMALL(IF(${is(1, e)},ROW(${a})),1))`,
        `=SUM(IFERROR(${p},7))`,
        `=SUM(--ISERROR(${is(1, e)}))+SUM(--ISNA(${keyIsNot(e, 2)}))`,
        `=SUM(--NOT(${is(1, e)}))`,
        `=TEXTJOIN(",",FALSE,${is(1, e, 10)}&"")`,
        `=SUM((${is(1, e)}=${is(2, f)})*1)`,
        `=SUM(${is(1, e)}*${is(1, e)})+SUM(${is(1, e)}+${isNot(1, e)})`,
        `=SUM(${compare('C1:C1', 'C1:C2', '=', e)}*${compare('C2:C2', 'C2:C3', '=', f)})`,
        `=MATCH(1,${compare('C1:C1', 'C1:C2', '=', e)}*${compare('C2:C2', 'C2:C3', '<>', f)},0)`,
        `=COUNT(1/${compare('C2:C2', 'C2:C3', '=', f)})`,
        `=ROWS(${compare('C1:C1', 'C1:C2', '=', e)})+SUM(--${is(1, e, 46, n + 5)})`,
        `=SUM(--${is(1, e, 43, n - 2)})+SUM(--${isNot(2, f, 43, n - 2)})`,
        `=SUM(--${is(1, e, n, 1, 'S2!')})+MATCH(1,${is(1, e, n, 1, 'S2!')}*${is(2, f)},0)`,
        `=SUM(${is(1, e)}*${isNot(2, 'S2!R1C5', n, 1, 'S2!')})`,
        `=SUM(--${is(1, 'R[1]C[0]')})`,
        `=SUM(--${is(1, `${e}:${e}`)})+SUM(--${is(1, `(${e})`)})`,
        `=SUM(--${is(1, `IF(TRUE,${e})`)})+SUM(--${is(1, `+${e}`)})`,
        `=SUM(--${is(1, `${e}&"q"`)})+SUM(--${isNot(1, `"nokey"&${f}`)})`,
        `=SUM(--ISNA(${is(2, '1/0')}))+SUM(--ISERROR(${keyIs('1/0', 2)}))+SUM(IF(ISNA(${isNot(1, '1/0')}),1,2))`,
        `=SUM(--${is(1, '{1}')})`,
        `=SUM(--${compare(`(${a})`, `(${wideA})`, '=', e)})`,
        `=SUM(--${compare(`INDEX(${a},0,1)`, `INDEX(${wideA},0,0)`, '=', e)})`,
        `=SUM(--${compare(`OFFSET(R1C1,0,0,${n},1)`, `OFFSET(R1C1,0,0,${n},2)`, '=', e)})`,
        `=SUM(--${compare(`INDIRECT("R1C2:R${n}C2",FALSE)`, `INDIRECT("R1C2:R${n}C3",FALSE)`, '=', f)})`,
        `=SUM(--${compare(`IF(TRUE,${a})`, `IF(TRUE,${wideA})`, '=', e)})`,
        `=SUM(--${compare(`${a}:${a}`, `${a}:${wideA}`, '=', e)})`,
        `=SUM(--${compare(`R1C1:INDEX(${a},${n})`, `R1C1:INDEX(${wideA},${n},2)`, '=', e)})`,
        `=AVERAGE(--${is(1, e)})+MAX(--${is(2, f)})+MIN(${is(1, e)}*1)+MEDIAN(${is(1, e)}*1)`,
        `=SUMPRODUCT(--${is(1, e)},--${is(2, f)},${range(n, 4)})`,
        `=SUMPRODUCT(${p},${v})+SUMPRODUCT(${p}*${range(n, 4)})`,
        `=COUNTIF(${a},${e})-SUM(--${is(1, e)})`,
        `=AND(${isNot(1, e)})&OR(${keyIs(e, 1)})&XOR(${is(2, f)})`,
        `=SUM(CHOOSE(${is(1, e)}+1,10,20))`,
        `=SUM(SWITCH(${is(1, e)},TRUE,1,FALSE,2))`,
        `=SUM(N(${is(1, e)}))&T(${is(1, e)})`,
        `=SUM(--${is(8, e)})+SUM(--${keyIsNot(e, 8)})`,
        `=SUM(--${is(9, f)})`,
        `=SUM(--${is(1, 'R1C8')})+SUM(--${is(1, 'R2C8')})+SUM(--${is(1, 'R3C8')})`,
        `=SUM(--${is(1, e)},--${is(1, f)},--${is(2, e)},--${is(2, f)},--${is(1, 'R1C5')},--${is(1, 'R2C5')})`,
        `=ISREF(${is(1, e)})&ROWS(${is(1, e)})&COLUMNS(${keyIs(e, 1)})&TYPE(${is(1, e)})&TYPE(${keyIs(e, 1)})`,
    ];
}

// How many rows hold each formula, each with a key of its own beside it.
const HOSTS = 5;
// The column of the first formula that takes its comparisons as written.
const FIRST = 20;

test('every reader of a column compared with one value gets what it gets of the cells compared one by one', () => {
    let state = SEED >>> 0;
    const random = () => {
        state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
        let mixed = Math.imul(state ^ (state >>> 16), 0x85ebca6b);
        mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
        return ((mixed ^ (mixed >>> 16)) >>> 0) / 4294967296;
    };
    const pick = <Item>(list: readonly Item[]): Item => list[Math.floor(random() * list.length)];
    const show = (value: Entry | FormulaError) => (typeof value === 'object' && value !== null ? value.text : value);
    let compared = 0;
    const distinct = new Map<number, Set<unknown>>();
    for (let book = 0; book < BOOKS; book += 1) {
        const n = 8 + Math.floor(random() * (book % 5 === 0 ? 300 : 30));
        const pools = [pick(POOLS), pick(POOLS)];
        const engine = new Engine(
            [
                { id: S, name: 'S', cells: () => {} },
                { id: S2, name: 'S2', cells: () => {} },
            ],
            0,
            7,
            false,
        );
        const put = (sheet: string, row: number, column: number, entry: Entry) => {
            if (entry === null) engine.clear(sheet, row, column);
            else if (typeof entry === 'string' && entry.startsWith('=')) engine.setFormula(sheet, row, column, entry);
            else engine.setValue(sheet, row, column, entry);
        };
        const keyCell = (pool: readonly Entry[]) => (random() < 0.1 ? pick(KEY_FORMULAS) : pick(pool));
        for (let row = 0; row < 3; row += 1) put(S, row, 7, pick(pools[row % 2]));
        const sorted = random() < 0.3;
        // Key columns filled at random, every other row, or in stretches with long empty ones between.
        const mode = Math.floor(random() * 4);
        const stretch = 2 + Math.floor(random() * 30);
        const filled = (row: number) =>
            mode === 2
                ? row % 2 === 0
                : mode === 3
                  ? Math.floor(row / stretch) % 3 === 0
                  : random() < (mode ? 0.9 : 0.4);
        for (let row = 0; row < n; row += 1) {
            if (filled(row)) {
                put(S, row, 0, sorted ? pools[0][Math.floor((row / n) * pools[0].length)] : keyCell(pools[0]));
            }
            if (filled(row)) put(S, row, 1, keyCell(pools[1]));
            if (random() < 0.9) put(S, row, 2, pick([1, 2, 3.5, 'v', null, true, row]));
            put(S, row, 3, pick(POOLS[3]));
            if (filled(row)) put(S2, row, 0, keyCell(pools[0]));
            if (filled(row)) put(S2, row, 1, keyCell(pools[1]));
        }
        put(S2, 0, 4, pick(pools[1]));
        const taken = shapes(n, TAKEN);
        const plain = shapes(n, PLAIN);
        for (let row = 0; row < HOSTS; row += 1) {
            put(S, row, 4, pick(pools[0].concat(POOLS[1])));
            put(S, row, 5, pick(pools[1].concat(POOLS[1])));
            for (const [k, formula] of taken.entries()) {
                put(S, row, FIRST + k, formula);
                put(S, row, FIRST + taken.length + k, plain[k]);
            }
        }
        // Lookups under the range of a key column, so each answer is a write to the column the next one reads.
        const own = [
            (compare: Compare) => `=SUM(--${compare(range(n, 1), range(n, 1, 1, 2), '=', 'R1C5')})`,
            (compare: Compare) =>
                `=MATCH(1,${compare(range(n, 1), range(n, 1, 1, 2), '=', 'R1C5')}*${compare(range(n, 2), range(n, 2, 1, 2), '=', 'R1C6')},0)`,
        ];
        for (let row = n + 60; row < n + 64; row += 1) {
            put(S, row, 0, own[0](TAKEN));
            put(S, row, 1, own[1](TAKEN));
            put(S, row, 10, own[0](PLAIN));
            put(S, row, 11, own[1](PLAIN));
        }
        const edits = () => {
            for (let k = 0; k < 3; k += 1) {
                const what = random();
                if (what < 0.3) put(S, Math.floor(random() * n), 0, keyCell(pools[0]));
                else if (what < 0.55) put(S, Math.floor(random() * n), 1, keyCell(pools[1]));
                else if (what < 0.65) put(S2, Math.floor(random() * n), Math.floor(random() * 2), keyCell(pools[0]));
                else if (what < 0.75) put(S, Math.floor(random() * 3), 7, pick(POOLS[1]));
                else if (what < 0.78)
                    put(S, Math.floor(random() * n), Math.floor(random() * 2), pick([null, NA, DIV0]));
                else if (what < 0.85) {
                    const index = HOSTS + Math.floor(random() * (n - HOSTS));
                    engine.editLines({ insert: random() < 0.5, spans: oneSpan(index, 1), sheet: S, rows: true });
                } else put(S, Math.floor(random() * HOSTS), 4 + Math.floor(random() * 2), pick(POOLS[1]));
            }
        };
        for (let round = 0; round < 6; round += 1) {
            // A capped pass, edits while formulas are still to be computed, then the rest.
            if (round % 2 === 1) {
                engine.recalc(1 + Math.floor(random() * 120));
                edits();
            }
            engine.recalc(ALL);
            for (let row = 0; row < n + 70; row += 1) {
                const hosts = row < HOSTS ? taken.length : row >= n + 55 ? 0 : -1;
                for (let k = 0; k < hosts || (hosts === 0 && k < 2); k += 1) {
                    const first = hosts === 0 ? k : FIRST + k;
                    const second = hosts === 0 ? 10 + k : FIRST + taken.length + k;
                    const actual = show(engine.valueOf(S, row, first));
                    const wanted = show(engine.valueOf(S, row, second));
                    if (!Object.is(actual, wanted)) {
                        throw new Error(
                            `book ${book} round ${round} n ${n} row ${row}: ${engine.formulaOf(S, row, first)} is ${String(actual)}, and cell by cell ${engine.formulaOf(S, row, second)} is ${String(wanted)}`,
                        );
                    }
                    if (hosts > 0 && actual === NAME.text) throw new Error(`no such function in ${taken[k]}`);
                    if (hosts > 0) distinct.set(k, (distinct.get(k) ?? new Set()).add(actual));
                    compared += 1;
                }
            }
            edits();
        }
    }
    console.log(`${BOOKS} workbooks, ${compared} values`);
    // A formula that answered one value throughout proved nothing.
    if (BOOKS >= 60) for (const [k, values] of distinct) expect([k, values.size > 1]).toEqual([k, true]);
    expect(compared).toBeGreaterThan(BOOKS * 1000);
}, 600_000);
