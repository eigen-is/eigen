import { describe, expect, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { MAX_RULE_RANGES } from '@workspace/lib/sheets';
import type { Rect, SheetContent } from '@workspace/lib/sheets/ops';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Landing } from '../../../engine/book/block-ops';
import {
    blockInput,
    blockLooks,
    blockRules,
    filteredRows,
    mergeOps,
    rangesAfter,
    runsOutside,
    sameRules,
} from '../../../engine/book/block-ops';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { below, randomOf } from './book-fixtures';

const RULE: DataValidationRule = { type: 'dropdown', type2: '', value1: 'a,b', value2: '' };
const validation = (ranges: Rect[], order = 'a0') => ({ ranges, order, rule: RULE });
const colored = (ranges: Rect[], order = 'a0'): NonNullable<SheetContent['records']['conditionalFormat']>[string] => ({
    type: 'default',
    conditionName: 'equal',
    ranges,
    order,
    conditionValue: [1],
    format: { cellColor: '#ff0000' },
});

function sheetsOf(...specs: SheetSpec[]) {
    const book = reader(workbookOf(...specs));
    return book.sheets();
}

// The landings of one source cell over each of the rectangles.
const from = (row: number, column: number, ...rects: Rect[]): Landing[] =>
    rects.map((rect) => ({ rect, from: [row, column] }));

function cellsOf(rects: readonly Rect[]): Set<string> {
    const cells = new Set<string>();
    for (const [top, left, bottom, right] of rects) {
        for (let r = top; r <= bottom; r += 1) for (let c = left; c <= right; c += 1) cells.add(`${r},${c}`);
    }
    return cells;
}

describe('engine/book/block-ops', () => {
    test('a landing writes what its source cell holds and wears, as a format per look and one input', () => {
        const book = workbookOf({ cells: { A1: 'x', B1: '=A1&"!"' }, looks: [['A1', { bl: 1 }]] });
        const sheet = reader(book).sheet('s1');
        if (!sheet) throw new Error('no sheet');
        const landings = [
            { rect: [2, 0, 4, 0] as const, from: [0, 0] as const },
            { rect: [2, 1, 2, 1] as const, from: [0, 1] as const },
        ];
        expect(blockLooks(sheet, landings).map(({ set }) => set)).toEqual([{ bl: 1 }, {}]);
        expect(blockInput(sheet, landings)).toEqual({
            kind: 'input',
            sheet: 's1',
            texts: ['=RC[-1]&"!"'],
            runs: [[[2, 0, 4, 0], { v: 'x' }]],
            cells: [[2, 1, { f: 0 }]],
        });
    });

    test('the rows a writer skips are the ones the filter leaves out, and a row hidden by hand is not', () => {
        const book = workbookOf({
            cells: { A1: 1 },
            rows: [[[4, 4], { hidden: 1 }]],
            records: {
                filter: { f: { rect: [0, 0, 9, 1] } },
                filterColumn: {
                    a: { filter: 'f', column: 0, rows: [[2, 3]] },
                    b: { filter: 'f', column: 1, rows: [[3, 6]] },
                },
            },
        });
        const sheet = reader(book).sheet('s1');
        if (!sheet) throw new Error('no sheet');
        expect(runsOutside(0, 9, filteredRows(sheet))).toEqual([
            [0, 1],
            [7, 9],
        ]);
    });

    test('a merge empties every cell it covers but its corner, and takes the place of the merges inside it', () => {
        const book = workbookOf({
            cells: { A1: 'kept', B1: 'gone', A2: 'gone too', C3: 'outside' },
            merges: ['A2:B2'],
        });
        const sheet = reader(book).sheet('s1');
        if (!sheet) throw new Error('no sheet');
        applyOps(book, mergeOps(sheet, 'm', [0, 0, 1, 1]));
        expect([sheet.value(0, 0), sheet.value(0, 1), sheet.value(1, 0), sheet.value(2, 2)]).toEqual([
            'kept',
            null,
            null,
            'outside',
        ]);
        expect([...sheet.records('merge').keys()]).toEqual(['m']);
        expect(mergeOps(sheet, 'one', [5, 5, 5, 5])).toEqual([
            { kind: 'record', sheet: 's1', type: 'merge', id: 'one', set: { rect: [5, 5, 5, 5] }, whole: 1 },
        ]);
    });

    test('a rule keeps its cells outside what is cleared and takes in what lands, over 2,000 random cases', () => {
        const random = randomOf(7);
        const rect = (): Rect => {
            const [top, left] = [below(random, 10), below(random, 10)];
            return [top, left, top + below(random, 3), left + below(random, 3)];
        };
        const rects = (most: number) => Array.from({ length: below(random, most + 1) }, rect);
        for (let round = 0; round < 2000; round += 1) {
            const [ranges, cleared, landed] = [rects(4), rects(2), rects(3)];
            const after = rangesAfter(ranges, cleared, landed);
            const out = cellsOf(cleared);
            const expected = new Set([...cellsOf(ranges)].filter((cell) => !out.has(cell)));
            for (const cell of cellsOf(landed)) expected.add(cell);
            expect(cellsOf(after)).toEqual(expected);
            expect(after.length).toBeLessThanOrEqual(4 * ranges.length * (1 + cleared.length) + landed.length);
        }
        // One cell landed down the rest of its column joins it.
        expect(rangesAfter([[0, 0, 0, 0]], [], [[1, 0, 9, 0]])).toEqual([[0, 0, 9, 0]]);
    });

    test('two cells lie under the same rules when the same rules, of either kind, cover both', () => {
        const [sheet] = sheetsOf({
            records: {
                validation: { v: validation([[0, 0, 1, 0]]) },
                conditionalFormat: { c: colored([[1, 0, 2, 0]]) },
            },
        });
        expect(sameRules(sheet, [0, 0], [1, 0])).toBe(false);
        expect(sameRules(sheet, [1, 0], [1, 0])).toBe(true);
        expect(sameRules(sheet, [2, 0], [0, 0])).toBe(false);
        expect(sameRules(sheet, [5, 5], [6, 6])).toBe(true);
    });

    test('on one sheet the cells a rule lands on join it, and they leave every rule their source is not under', () => {
        const [sheet] = sheetsOf({
            records: {
                validation: {
                    v: validation([[0, 0, 0, 0]]),
                    under: validation([
                        [2, 2, 3, 2],
                        [9, 9, 9, 9],
                    ]),
                },
                conditionalFormat: { c: colored([[0, 0, 0, 0]]), gone: colored([[2, 2, 2, 2]]) },
            },
        });
        expect(blockRules(sheet, sheet, [...from(0, 0, [2, 2, 2, 2]), ...from(1, 0, [3, 2, 3, 2])])).toEqual([
            {
                kind: 'record',
                sheet: 's1',
                type: 'conditionalFormat',
                id: 'c',
                set: colored([
                    [0, 0, 0, 0],
                    [2, 2, 2, 2],
                ]),
                whole: 1,
            },
            { kind: 'record', sheet: 's1', type: 'conditionalFormat', id: 'gone' },
            { kind: 'record', sheet: 's1', type: 'validation', id: 'under', set: validation([[9, 9, 9, 9]]), whole: 1 },
            {
                kind: 'record',
                sheet: 's1',
                type: 'validation',
                id: 'v',
                set: validation([
                    [0, 0, 0, 0],
                    [2, 2, 2, 2],
                ]),
                whole: 1,
            },
        ]);
    });

    test('a landing inside its own rule writes no rule', () => {
        const [sheet] = sheetsOf({ records: { validation: { v: validation([[0, 0, 9, 0]]) } } });
        expect(blockRules(sheet, sheet, from(0, 0, [5, 0, 9, 0]))).toEqual([]);
    });

    test('on another sheet the cells a rule lands on are a new rule, last in order, in the order of the rules', () => {
        const [source, landing] = sheetsOf(
            {
                records: {
                    validation: { late: validation([[0, 0, 0, 1]], 'a2'), early: validation([[0, 1, 0, 1]], 'a1') },
                },
            },
            { records: { validation: { there: validation([[0, 0, 5, 5]], 'a5') } } },
        );
        const ops = blockRules(source, landing, [...from(0, 0, [1, 1, 2, 1]), ...from(0, 1, [1, 2, 2, 2])]);
        if (typeof ops === 'string') throw new Error(ops);
        expect(ops[0]).toEqual({
            kind: 'record',
            sheet: 's2',
            type: 'validation',
            id: 'there',
            set: validation(
                [
                    [0, 0, 0, 5],
                    [1, 0, 2, 0],
                    [1, 3, 2, 5],
                    [3, 0, 5, 5],
                ],
                'a5',
            ),
            whole: 1,
        });
        const made = ops.slice(1).map((op) => (op.type === 'validation' && op.whole ? op.set : undefined));
        expect(made.map((set) => set?.ranges)).toEqual([[[1, 2, 2, 2]], [[1, 1, 2, 2]]]);
        const [first, second] = made.map((set) => set?.order ?? '');
        expect(first > 'a5' && second > first).toBe(true);
        expect(new Set(ops.slice(1).map(({ id }) => id)).size).toBe(2);
    });

    test(`a landing that would leave a rule more than ${MAX_RULE_RANGES} ranges is refused`, () => {
        const spread = (count: number): Rect[] => Array.from({ length: count }, (_, i): Rect => [2 * i, 5, 2 * i, 5]);
        const [sheet] = sheetsOf({ records: { validation: { v: validation([[0, 0, 0, 0]]) } } });
        // Every other row of a column: the rule lands on each, and none join.
        expect(blockRules(sheet, sheet, from(0, 0, ...spread(MAX_RULE_RANGES)))).toEqual(expect.any(String));
        expect(blockRules(sheet, sheet, from(0, 0, ...spread(MAX_RULE_RANGES - 1)))).toEqual(expect.any(Array));
    });
});
