import { expect, test } from 'bun:test';
import type { FormulaError, Literal } from '../../index';
import { DIV0, Engine, NA, NAME } from '../../index';

// A rank, a k-th value and a count above, below or beside a value answer from the order of their column. The law
// writes each of them twice: once as one range, which the order answers, and once in a form the order never
// takes, a range split into a union or a criterion written twice, which reads the cells. The two are equal, stored
// and asked, through edits, line inserts and deletes and their undo, rows left out and capped passes.
// A long run by hand: ORDER_LAW_SEED=7 ORDER_LAW_BOOKS=2000 bun test ./src/test/eval/order-law.test.ts
const SEED = Number(process.env['ORDER_LAW_SEED'] ?? 1);
const BOOKS = Number(process.env['ORDER_LAW_BOOKS'] ?? 60);

const ALL = Number.POSITIVE_INFINITY;
const S = 's1';
const S2 = 's2';

type Entry = Literal | null;

const NUMBERS: readonly Entry[] = [
    ...[1, 2, 3, 5, 5, 7.5, 0, -0, -3, 0.3, 0.1 + 0.2, 1.0000000000000002, 0.9999999999999999, 1, 1e15, 1e15 + 1],
    ...[999999999999999, 999999999999999.4, 123456789012345.6, 123456789012345.7, 45000, 45000.5, 45001, 1e-320],
    ...[-1e300, 0.30000000000000004, 0.29999999999999993],
];
const TEXTS: readonly Entry[] = [
    ...['a', 'A', 'b', 'ab', 'k5', 'K5', 'k10', 'k1', 'coop', 'co-op', "co'op", 'é', 'e', 'f', '', '5', ' 1', '1e0'],
    ...['zz', 'a*', '?', '~a', 'ß', 'SS', 'ss', 'TRUE', '#N/A', '-', "'", 'k?', 'k/'],
];
const POOLS: readonly (readonly Entry[])[] = [
    NUMBERS,
    TEXTS,
    [...NUMBERS, ...TEXTS, true, false, null, null, NA, DIV0],
    [...NUMBERS, ...TEXTS, true, false, null, null, null],
    [1, 2, 3, 'a', 'b', null],
    [...NUMBERS, null, null, 'a', true],
    [5, 5, 5, 6, '5', 'k5', 'k5', 'K5'],
];

// Formulas a data cell can hold: each reads a key cell, so a pass that stops leaves it with the value it had.
const DATA_FORMULAS = ['=R1C7', '=R2C7+1', '=R1C6&""', '=1/0', '=R3C7*1', '=RC[5]'];

const OPERATORS = ['>', '>=', '<', '<=', '<>', '=', ''];
const CRITERIA: readonly Entry[] = [
    ...['<>', '', '=', '>', '<', '>=', '<>x', '<>a*', '>a*', '<?', '<>~a', '>TRUE', '<>TRUE', '>=FALSE', '<>#N/A'],
    ...['>#N/A', '>1.0000000000000002', '<=0.30000000000000004', '<>0.30000000000000004', '>=999999999999999.4'],
    ...['<>-0', '>-0', '<0', '>=é', '<co-op', '>=coop', "<=co'op", true, false, null, NA],
];

function range(column: number, top: number, rows: number, width = 1): string {
    return `R${top}C${column}:R${top + rows - 1}C${column + width - 1}`;
}

// The same cells as two ranges, one above the other.
function split(column: number, top: number, rows: number): string {
    const first = rows >> 1;
    return `${range(column, top, first)},${range(column, top + first, rows - first)}`;
}

// Each formula as the order answers it and as the cells are read: the key of its row is RC6, a place or a number
// to rank RC7 and a share RC8.
function shapes(n: number): [string, string][] {
    const made: [string, string][] = [];
    const counted = (cells: string) => {
        made.push([`=COUNTIF(${cells},RC6)`, `=COUNTIFS(${cells},RC6,${cells},RC6)`]);
    };
    counted(range(1, 1, n));
    counted(range(2, 1, n));
    counted(range(2, 2, n - 1));
    counted(range(1, 3, n - 5));
    counted(range(1, 1, n + 40));
    counted(range(1, 2, 5));
    counted('C1:C1');
    counted('C2:C2');
    counted(range(1, 1, n, 2));
    counted('C1:C4');
    counted(`S2!${range(1, 1, n)}`);
    counted(range(9, 1, n));
    const a = range(1, 1, n);
    const b = range(2, 2, n - 1);
    made.push(
        [`=COUNTIF(${a},">"&RC7)`, `=COUNTIFS(${a},">"&RC7,${a},">"&RC7)`],
        [`=COUNTIF(${b},"<="&RC7)`, `=COUNTIFS(${b},"<="&RC7,${b},"<="&RC7)`],
        [`=COUNTIF(${a},"<>"&RC7)`, `=COUNTIFS(${a},"<>"&RC7,${a},"<>"&RC7)`],
        [`=COUNTIF(${a},">k5")`, `=COUNTIFS(${a},">k5",${a},">k5")`],
        [`=COUNTIFS(${b},RC6)`, `=COUNTIFS(${b},RC6,${b},RC6)`],
        [`=SUM(COUNTIF(${a},R1C6:R4C6))`, `=SUM(COUNTIFS(${a},R1C6:R4C6,${a},R1C6:R4C6))`],
        [`=SUMPRODUCT(1/COUNTIF(${a},${a}))`, `=SUMPRODUCT(1/COUNTIFS(${a},${a},${a},${a}))`],
        [`=SUMIF(${a},RC6)`, `=SUMIFS(${a},${a},RC6,${a},RC6)`],
        [`=SUMIF(${a},RC6,${range(2, 1, n)})`, `=SUMIFS(${range(2, 1, n)},${a},RC6,${a},RC6)`],
        [`=AVERAGEIF(${b},RC6)`, `=AVERAGEIFS(${b},${b},RC6,${b},RC6)`],
    );
    const numbers = (cells: string, parts: string) => {
        made.push(
            [`=LARGE(${cells},RC7)`, `=LARGE((${parts}),RC7)`],
            [`=SMALL(${cells},RC7)`, `=SMALL((${parts}),RC7)`],
            [`=MEDIAN(${cells})`, `=MEDIAN(${parts})`],
            [`=PERCENTILE(${cells},RC8)`, `=PERCENTILE((${parts}),RC8)`],
            [`=PERCENTILE.EXC(${cells},RC8)`, `=PERCENTILE.EXC((${parts}),RC8)`],
            [`=QUARTILE(${cells},RC7)`, `=QUARTILE((${parts}),RC7)`],
            [`=QUARTILE.EXC(${cells},RC7)`, `=QUARTILE.EXC((${parts}),RC7)`],
            [`=RANK(RC7,${cells})`, `=RANK(RC7,(${parts}))`],
            [`=RANK.EQ(RC7,${cells},1)`, `=RANK.EQ(RC7,(${parts}),1)`],
            [`=RANK.AVG(RC7,${cells})`, `=RANK.AVG(RC7,(${parts}))`],
            [`=RANK.AVG(RC7,${cells},1)`, `=RANK.AVG(RC7,(${parts}),1)`],
        );
    };
    numbers(a, split(1, 1, n));
    numbers(b, split(2, 2, n - 1));
    numbers(range(1, 1, n + 40), split(1, 1, n + 40));
    numbers('C1:C1', split(1, 1, 1048576));
    numbers(range(9, 1, n), split(9, 1, n));
    numbers(range(2, 3, 4), split(2, 3, 4));
    numbers(`S2!${a}`, `S2!${range(1, 1, 3)},S2!${range(1, 4, n - 3)}`);
    // A union is no one range, and a block of two columns no one column.
    made.push(
        [`=LARGE((${a},${a}),RC7)`, `=LARGE((${split(1, 1, n)},${a}),RC7)`],
        [`=LARGE((${range(9, 1, n)},${range(9, 1, 3)}),RC7)`, `=LARGE((${split(9, 1, n)},${range(9, 1, 3)}),RC7)`],
        [`=RANK(RC7,(${range(9, 1, n)},${range(10, 1, n)}))`, `=RANK(RC7,(${split(9, 1, n)},${range(10, 1, n)}))`],
        [`=LARGE(${range(9, 1, n, 2)},RC7)`, `=LARGE((${range(9, 1, n, 2)},R1C19),RC7)`],
        [`=MEDIAN(${range(9, 1, n, 2)})`, `=MEDIAN(${range(9, 1, n, 2)},R1C19)`],
        [`=RANK(RC7,(${a},${a}))`, `=RANK(RC7,(${a},${split(1, 1, n)}))`],
        [`=MEDIAN(${range(1, 1, n, 2)})`, `=MEDIAN(${range(1, 1, n, 2)},R1C19)`],
        [`=SMALL(${range(1, 1, n, 2)},RC7)`, `=SMALL((${range(1, 1, n, 2)},R1C19),RC7)`],
        // The rows a sheet leaves out, and errors passed over.
        [`=AGGREGATE(14,5,${a},RC7)`, `=AGGREGATE(14,5,(${split(1, 1, n)}),RC7)`],
        [`=AGGREGATE(12,4,${a})`, `=AGGREGATE(12,4,(${split(1, 1, n)}))`],
        [`=AGGREGATE(15,6,${a},RC7)`, `=AGGREGATE(15,6,(${split(1, 1, n)}),RC7)`],
        [`=AGGREGATE(16,7,${b},RC8)`, `=AGGREGATE(16,7,(${split(2, 2, n - 1)}),RC8)`],
    );
    return made;
}

// How many rows hold each formula, each with keys of its own beside it.
const HOSTS = 4;
const FIRST = 20;
// The columns of the first sheet that hold data on the rows under the hosts.
const DATA_COLUMNS = [0, 1, 2, 3, 8, 9];

test('what the order of a column answers is what the cells answer, read one by one', () => {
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
    let asked = 0;
    const distinct = new Map<number, Set<unknown>>();
    for (let book = 0; book < BOOKS; book += 1) {
        const n = 8 + Math.floor(random() * (book % 5 === 0 ? 300 : 30));
        const pools = [pick(POOLS), pick(POOLS), pick(POOLS), pick(POOLS)];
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
        const cell = (pool: readonly Entry[]) => (random() < 0.05 ? pick(DATA_FORMULAS) : pick(pool));
        const criterion = (): Entry => {
            const what = random();
            if (what < 0.3) return pick(CRITERIA);
            const operand = pick(what < 0.65 ? pools[0] : pools[1]);
            if (what < 0.4 || typeof operand === 'object') return operand;
            return pick(OPERATORS) + String(Object.is(operand, -0) ? '-0' : operand);
        };
        const keys = (row: number) => {
            // A criterion that starts with = is a text, not a formula.
            const key = criterion();
            if (key === null) engine.clear(S, row, 5);
            else engine.setValue(S, row, 5, key);
            put(S, row, 6, random() < 0.5 ? pick([1, 2, 3, 1.5, 0, n, 4, -1, 0.5]) : pick(pools[0]));
            put(S, row, 7, pick([0, 0.1, 0.25, 0.5, 0.9, 1, 1.2, -0.1, 1 / 3]));
        };
        const density = pick([0.4, 0.9, 1]);
        for (let row = 0; row < n; row += 1) {
            for (let column = 0; column < 4; column += 1) {
                if (random() < density) put(S, row, column, cell(pools[column]));
            }
            if (random() < density) put(S2, row, 0, cell(pools[0]));
            // A column of numbers under a header, as a ranked list has one.
            put(S, row, 8, row === 0 ? 'head' : pick(NUMBERS));
            put(S, row, 9, pick(NUMBERS));
        }
        const pairs = shapes(n);
        for (let row = 0; row < HOSTS; row += 1) {
            keys(row);
            for (const [k, [ordered, read]] of pairs.entries()) {
                put(S, row, FIRST + k, ordered);
                put(S, row, FIRST + pairs.length + k, read);
            }
        }
        // Counts under the range they count in, so each answer is a write to the column the next one reads.
        const own: [string, string] = [
            `=COUNTIF(${range(1, 1, n)},">1")+0*SUM(R[-1]C)`,
            `=COUNTIFS(${range(1, 1, n)},">1",${range(1, 1, n)},">1")+0*SUM(R[-1]C[-10])`,
        ];
        for (let row = n + 60; row < n + 64; row += 1) {
            put(S, row, 0, own[0]);
            put(S, row, 10, own[1]);
        }
        const edit = () => {
            const what = random();
            if (what < 0.55) put(S, Math.floor(random() * n), Math.floor(random() * 4), cell(pick(pools)));
            else if (what < 0.65) put(S, 1 + Math.floor(random() * (n - 1)), 8, pick(NUMBERS));
            else if (what < 0.75) put(S2, Math.floor(random() * n), 0, cell(pools[0]));
            else if (what < 0.8) put(S, Math.floor(random() * n), Math.floor(random() * 2), pick([null, NA, 'k5']));
            else if (what < 0.9) keys(Math.floor(random() * HOSTS));
            else lines();
        };
        // Lines inserted or deleted under the hosts, asked while they stand, and taken back as undo takes them: the
        // inverse edit, the cells it took out written back and the texts it lost.
        const lines = () => {
            const first = HOSTS + Math.floor(random() * (n - HOSTS));
            const count = 1 + Math.floor(random() * 3);
            const sheet = random() < 0.8 ? S : S2;
            const insert = random() < 0.5;
            const gone: [number, number, Entry][] = [];
            for (let row = first; !insert && row < first + count; row += 1) {
                for (const column of sheet === S ? DATA_COLUMNS : [0]) {
                    const entry = engine.formulaOf(sheet, row, column) ?? engine.valueOf(sheet, row, column);
                    gone.push([row, column, entry]);
                }
            }
            const spans: [number, number][] = [[first, first + count - 1]];
            const { rewrites } = engine.editLines({ sheet, rows: true, spans, insert });
            if (random() < 0.5) engine.recalc(1 + Math.floor(random() * 20));
            ask(`${insert ? 'insert' : 'delete'} of ${count} at ${first}`);
            engine.editLines({ sheet, rows: true, spans, insert: !insert });
            for (const [row, column, entry] of gone) put(sheet, row, column, entry);
            const back = (row: number) => (row < first ? row : insert ? row - count : row + count);
            for (const { sheet: where, top, left, bottom, right, lost } of rewrites) {
                if (lost !== null) engine.fillFormula(where, back(top), left, back(bottom), right, lost);
            }
        };
        const differ = (where: string, ordered: string, actual: unknown, read: string, wanted: unknown) => {
            throw new Error(
                `book ${book} n ${n} ${where}: ${ordered} is ${String(actual)}, and of the cells ${read} is ${String(wanted)}`,
            );
        };
        // Every pair asked at every host row, three times over: before the order is built and from it.
        const ask = (where: string) => {
            for (let k = 0; k < pairs.length; k += 1) {
                if (random() < 0.7) continue;
                const ordered = engine.compile(S, pairs[k][0]);
                const read = engine.compile(S, pairs[k][1]);
                for (let time = 0; time < 3; time += 1) {
                    for (let row = 0; row < HOSTS; row += 1) {
                        const actual = show(ordered(row, 40));
                        const wanted = show(read(row, 40));
                        if (!Object.is(actual, wanted))
                            differ(`${where} ask ${time}`, pairs[k][0], actual, pairs[k][1], wanted);
                        asked += 1;
                    }
                }
            }
        };
        for (let round = 0; round < 6; round += 1) {
            if (round % 3 === 1) {
                const out = Math.floor(random() * n);
                engine.setRowsOut(S, random() < 0.5 ? [out, out + Math.floor(random() * 4)] : [], [0, 0]);
            }
            // A capped pass, asks and edits while formulas are still to be computed, then the rest.
            if (round % 2 === 1) {
                engine.recalc(1 + Math.floor(random() * 150));
                ask(`round ${round} stopped`);
                edit();
                ask(`round ${round} stopped and edited`);
            }
            engine.recalc(ALL);
            for (let row = 0; row < n + 64; row += 1) {
                const hosts = row < HOSTS ? pairs.length : row >= n + 60 ? 0 : -1;
                for (let k = 0; k < hosts || (hosts === 0 && k < 1); k += 1) {
                    const first = hosts === 0 ? 0 : FIRST + k;
                    const second = hosts === 0 ? 10 : FIRST + pairs.length + k;
                    const actual = show(engine.valueOf(S, row, first));
                    const wanted = show(engine.valueOf(S, row, second));
                    if (!Object.is(actual, wanted)) {
                        const ordered = engine.formulaOf(S, row, first) ?? '';
                        differ(
                            `round ${round} row ${row}`,
                            ordered,
                            actual,
                            engine.formulaOf(S, row, second) ?? '',
                            wanted,
                        );
                    }
                    if (hosts > 0 && actual === NAME.text) throw new Error(`no such function in ${pairs[k][0]}`);
                    if (hosts > 0) distinct.set(k, (distinct.get(k) ?? new Set()).add(actual));
                    compared += 1;
                }
            }
            ask(`round ${round}`);
            edit();
            if (round % 2 === 0) ask(`round ${round} edited`);
            edit();
            edit();
        }
    }
    console.log(`${BOOKS} workbooks, ${compared} values stored and ${asked} asked`);
    // A formula that answered one value throughout proved nothing.
    if (BOOKS >= 60) for (const [k, values] of distinct) expect([k, values.size > 1]).toEqual([k, true]);
    expect(compared).toBeGreaterThan(BOOKS * 1000);
}, 600_000);
