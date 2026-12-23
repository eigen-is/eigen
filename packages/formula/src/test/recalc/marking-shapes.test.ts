import { describe, expect, test } from 'bun:test';
import { costRatio } from '../../../../lib/src/test/cost-ratio';
import { Fact, shapeFacts } from '../../eval/facts';
import { FUNCTIONS } from '../../functions/library';
import { ReverseIndex } from '../../recalc/reverse-index';
import { SETTLED } from '../../store/column';
import type { CellSink } from '../../store/workbook';
import { Workbook } from '../../store/workbook';
import { parseA1, sheetFinder } from '../../text';
import { random } from '../store/support';
import { keyOf } from '../text/support';
import { factsOf } from './closure';

// The work of a marking grows with the workbook, not with its square: each shape is marked at its size, and sixteen times
// as often at a sixteenth of it, which costs about the same, where work that grows with the square costs sixteen times
// as much. Each shape is one on which an index that searches rows only, or that keeps finding formulas it has flagged,
// does grow with the square.

type Shape = {
    // Fills a workbook of `n` lines and gives the seed spans of the edit and how many formulas it has to flag.
    readonly cells: (n: number, cell: CellSink) => void;
    readonly seeds: (n: number) => number[];
    readonly flagged: (n: number) => number;
};

// Marks a workbook of `n` lines, and settles what a marking flagged so the next one starts from the state the load left.
function marker(shape: Shape, n: number) {
    const workbook = new Workbook([{ id: 's', name: 's', cells: (cell) => shape.cells(n, cell) }], false);
    const index = new ReverseIndex();
    for (const sheet of workbook.sheets) index.forget(sheet);
    const facts = factsOf(workbook);
    index.rebuild(workbook, (shape) => facts[shape]);
    const seeds = shape.seeds(n);
    // Gives how many formulas the marking flagged.
    const mark = (): number => {
        index.mark(workbook, seeds, false);
        let pending = 0;
        for (const column of workbook.sheets[0].columns) {
            pending += column.pending;
            for (let row = 0; column.pending > 0 && row < column.length; row += 1) {
                if (column.kind[row] > SETTLED) column.computed(row);
            }
        }
        return pending;
    };
    return {
        mark,
        markTimes: (times: number) => {
            for (let i = 0; i < times; i += 1) mark();
        },
    };
}

// Numbers in A on every other row, B = A*2 and C = B+$F$1 on those rows, so every formula is a run of its own.
function ladder(n: number, cell: CellSink): void {
    cell(0, 5, 1, null);
    for (let line = 0; line < n; line += 1) {
        cell(line * 2, 0, line, null);
        cell(line * 2, 1, 0, '=RC[-1]*2');
        cell(line * 2, 2, 0, '=RC[-1]+R1C6');
    }
}
const ladderSeeds = (n: number) => [0, 5, 0, 0, 0, 0, 0, n * 2];

// A formula on every other row of A that reads the hub at C1, so one edit of the hub flags `n` separate runs, and
// beside each a reader at E.
function fed(reader: (line: number, n: number) => string): Shape {
    return {
        cells: (n, cell) => {
            cell(0, 2, 1, null);
            for (let line = 0; line < n; line += 1) {
                cell(line * 2 + 1, 0, 0, '=R1C3');
                cell(line * 2 + 1, 4, 0, reader(line, n));
            }
        },
        seeds: () => [0, 2, 0, 0],
        flagged: (n) => n * 2,
    };
}

// The lines in an order that neither rises nor falls.
const scattered = (line: number, n: number) => (line * 7919) % n;

// Per shape its lines, and the rounds that keep a reading well over the clock's grain.
const SHAPES: [string, number, number, Shape][] = [
    [
        'one tall reader beside small ones',
        24_000,
        8,
        {
            cells: (n, cell) => {
                ladder(n, cell);
                cell(0, 4, 0, '=SUM(C1:C1)');
            },
            seeds: ladderSeeds,
            flagged: (n) => n * 2 + 1,
        },
    ],
    [
        'a wide row reader and a whole-sheet reader beside tall ones',
        24_000,
        8,
        {
            cells: (n, cell) => {
                ladder(n, cell);
                cell(0, 4, 0, '=SUM(C1:C1)');
                cell(2, 4, 0, '=SUM(R2:R2)');
                cell(4, 4, 0, '=SUM(C2:C3)');
                cell(1, 7, 0, '=SUM(R1:R1048576)');
            },
            seeds: ladderSeeds,
            flagged: (n) => n * 2 + 4,
        },
    ],
    [
        'whole-column readers of a column each, and a hub',
        4_000,
        160,
        {
            cells: (n, cell) => {
                cell(0, 0, 1, null);
                for (let line = 0; line < n; line += 1) cell(line * 2, 1, 0, `=R1C1+SUM(C${line + 3}:C${line + 3})`);
            },
            seeds: () => [0, 0, 0, 0],
            flagged: (n) => n,
        },
    ],
    [
        'lookups in two whole columns, each a shape of its own',
        9_600,
        96,
        {
            cells: (n, cell) => {
                cell(0, 0, 1, null);
                for (let line = 0; line < n; line += 1) cell(line, 3, 0, `=VLOOKUP(${line},C1:C2,2,FALSE)`);
            },
            seeds: () => [0, 0, 0, 0],
            flagged: (n) => n,
        },
    ],
    ['runs that feed lookups in their own column', 1_600, 192, fed((line) => `=VLOOKUP(${line},C1:C1,1,FALSE)`)],
    [
        'runs that feed lookups that also read one cell',
        1_600,
        192,
        fed((line) => `=VLOOKUP(${line},C1:C1,1,FALSE)+R1C1`),
    ],
    [
        'runs that feed sums of a range that ends in no order',
        1_600,
        96,
        fed((line, n) => `=SUM(R1C1:R${scattered(line, n) * 2 + 2}C1)`),
    ],
    [
        'runs that feed sums of the column to the left, each over a block eight columns wide',
        2_400,
        32,
        {
            cells: (n, cell) => {
                cell(0, 10, 1, null);
                for (let line = 0; line < n; line += 1) {
                    cell(line * 2 + 1, 0, 0, '=R1C11');
                    for (let c = 1; c < 9; c += 1) cell(line * 2, c, 0, `=SUM(C[-1]:C[-1])+${line}`);
                }
            },
            seeds: () => [0, 10, 0, 0],
            flagged: (n) => n * 9,
        },
    ],
    [
        'a running total of a column whose runs are flagged one by one',
        12_000,
        32,
        {
            cells: (n, cell) => {
                cell(0, 3, 1, null);
                for (let row = 0; row < n * 2; row += 1) {
                    if (row % 2 === 0) cell(row, 0, 0, '=R1C4');
                    cell(row, 1, 0, '=SUM(R1C1:RC1)');
                }
            },
            seeds: () => [0, 3, 0, 0],
            flagged: (n) => n * 3,
        },
    ],
    [
        'every cell a shape of its own',
        24_000,
        48,
        {
            cells: (n, cell) => {
                cell(0, 0, 1, null);
                for (let line = 0; line < n; line += 1) cell(line, 1, 0, `=R1C1+${line}`);
            },
            seeds: () => [0, 0, 0, 0],
            flagged: (n) => n,
        },
    ],
    [
        'a chain',
        24_000,
        48,
        {
            cells: (n, cell) => {
                cell(0, 0, 1, null);
                for (let line = 1; line <= n; line += 1) cell(line, 0, 0, '=R[-1]C+1');
            },
            seeds: () => [0, 0, 0, 0],
            flagged: (n) => n,
        },
    ],
];

describe('the work of a marking grows with the workbook, not with its square', () => {
    test.each(SHAPES)('%s', async (_name, n, rounds, shape) => {
        const small = marker(shape, n / 16);
        const large = marker(shape, n);
        expect([small.mark(), large.mark()]).toEqual([shape.flagged(n / 16), shape.flagged(n)]);
        const ratio = await costRatio(
            { run: () => large.markTimes(rounds) },
            { run: () => small.markTimes(rounds * 16) },
        );
        expect(ratio).toBeLessThan(4);
    });

    test('writes in no order under a window that moves with its host flag every host once', () => {
        const n = 3000;
        const next = random(7);
        const workbook = new Workbook(
            [
                {
                    id: 's',
                    name: 's',
                    cells: (cell) => {
                        for (let row = 0; row < n; row += 1) cell(row, 1, 0, '=SUM(R[-20]C[-1]:RC[-1])');
                    },
                },
            ],
            true,
        );
        const index = new ReverseIndex();
        for (const sheet of workbook.sheets) index.forget(sheet);
        const facts = factsOf(workbook);
        index.rebuild(workbook, (shape) => facts[shape]);
        const seeds: number[] = [];
        for (let i = 0; i < 400; i += 1) {
            const row = 100 + Math.floor(next() * (n - 200));
            seeds.push(0, 0, row, row);
        }
        index.mark(workbook, seeds, false);
        const rows = new Set<number>();
        for (let i = 2; i < seeds.length; i += 4)
            for (let row = seeds[i]; row <= seeds[i] + 20; row += 1) rows.add(row);
        expect(workbook.sheets[0].columns[1].pending).toBe(rows.size);
    });

    test('a marking flags what reads cells it does not name, and never a formula for drawing or reading the clock', () => {
        const workbook = new Workbook(
            [
                {
                    id: 's',
                    name: 's',
                    cells: (cell) => {
                        cell(0, 0, 5, null);
                        cell(0, 1, 6, '=RC[-1]+1');
                        cell(0, 2, 5, '=OFFSET(RC[-2],0,0)');
                        cell(0, 3, 0.5, '=RAND()');
                        cell(0, 4, 1, '=NOW()');
                        cell(0, 5, 0.5, '=RC[-2]+0');
                        cell(0, 6, 0.5, '=RAND()+RC[-6]');
                    },
                },
            ],
            true,
        );
        const index = new ReverseIndex();
        for (const sheet of workbook.sheets) index.forget(sheet);
        const facts = factsOf(workbook);
        index.rebuild(workbook, (shape) => facts[shape]);
        index.mark(workbook, [0, 0, 0, 0], false);
        expect(workbook.sheets[0].columns.map((column) => column.pending)).toEqual([0, 1, 1, 0, 0, 0, 1]);
    });
});

describe('the shapes that take the clock', () => {
    const find = sheetFinder([{ id: 's', name: 's' }]);
    const facts = (formula: string): number => {
        const tree = parseA1(formula, 20, 20, find);
        if ('reason' in tree) throw new Error(`${formula}: ${tree.reason}`);
        return shapeFacts(tree, FUNCTIONS);
    };

    test.each([
        ['=NOW()', true],
        ['=TODAY()-A1', true],
        ['=RAND()', true],
        ['=A1+A2+RANDBETWEEN(1,6)', true],
        ['=IF(A1,NOW(),1)', true],
        ['=IF(FALSE,RAND(),5)', true],
        ['=N(NOW())*0', true],
        ['=SUM(A1:A3*RAND())', true],
        ['=-(1+ROUND(RAND(),2))%', true],
        ['=DATEVALUE("1/2")', true],
        ['=TIMEVALUE(A1)', true],
        ['=A1', false],
        ['="NOW()"', false],
        ['=T("RAND()")&A1', false],
        ['=SUM(A1:A3)+ROW()', false],
        ['=NOSUCH(1)', false],
    ])('%s calls a function that reads the clock or draws: %p', (formula, clock) => {
        expect((facts(formula) & Fact.Clock) !== 0).toBe(clock);
    });

    test('a formula this build cannot evaluate keeps that fact beside the clock', () => {
        expect(facts('=[1]Sheet1!A1+NOW()') & (Fact.Kept | Fact.Clock)).toBe(Fact.Kept | Fact.Clock);
    });

    test('the index lists the blocks of clock formulas, and none this build cannot evaluate', () => {
        const kept = keyOf('=[1]Sheet1!A1+NOW()', 0, 4, find);
        const workbook = new Workbook(
            [
                {
                    id: 's',
                    name: 's',
                    cells: (cell) => {
                        cell(0, 0, 5, null);
                        cell(0, 1, 6, '=RC[-1]+1');
                        for (let row = 2; row <= 4; row += 1) {
                            cell(row, 2, 0.5, '=RAND()+R1C1');
                            cell(row, 3, 0.5, '=RAND()+R1C1');
                        }
                        cell(0, 4, 7, kept);
                        cell(6, 4, '', '="NOW()"');
                        cell(7, 4, 1, '=R[-5]C[-2]');
                    },
                },
                { id: 't', name: 't', cells: (cell) => cell(9, 1, 1, '=IF(R1C1,NOW(),1)') },
            ],
            false,
        );
        const index = new ReverseIndex();
        for (const sheet of workbook.sheets) index.forget(sheet);
        const facts = factsOf(workbook);
        index.rebuild(workbook, (shape) => facts[shape]);
        // The blocks that take the clock, each without its shape.
        const clocks = () => index.reading([], [Fact.Clock]).filter((_, at) => at % 6 < 5);
        expect(clocks()).toEqual([0, 2, 3, 2, 4, 1, 1, 1, 9, 9]);
        workbook.setValue(workbook.sheets[1], 9, 1, 3);
        index.forget(workbook.sheets[1]);
        index.rebuild(workbook, (shape) => workbook.shapes.facts[shape]);
        expect(clocks()).toEqual([0, 2, 3, 2, 4]);
    });
});
