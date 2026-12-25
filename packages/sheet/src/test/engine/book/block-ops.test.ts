import { describe, expect, test } from 'bun:test';
import { MAX_RULE_RANGES } from '@workspace/lib/sheets';
import type { Rect, SheetContent } from '@workspace/lib/sheets/ops';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Landing } from '../../../engine/book/block-ops';
import {
    blockInput,
    blockLooks,
    blockRules,
    cutsMerge,
    filteredRows,
    mergeOps,
    ruleKindsNear,
    runsOutside,
    sameRules,
} from '../../../engine/book/block-ops';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { listRule } from '../../state/factories/validations';

const KINDS = ['conditionalFormat', 'validation'] as const;
const RULE = listRule(['a', 'b']);
const validation = (ranges: Rect[], order = 'a0') => ({ ranges, order, rule: RULE });
const colored = (ranges: Rect[], order = 'a0'): NonNullable<SheetContent['records']['conditionalFormat']>[string] => ({
    type: 'default',
    conditionName: 'equal',
    ranges,
    order,
    conditionValue: [1],
    look: { bg: '#ff0000' },
});

function sheetsOf(...specs: SheetSpec[]) {
    const book = reader(workbookOf(...specs));
    return book.sheets();
}

// The landings of one source cell over each of the rectangles.
const from = (row: number, column: number, ...rects: Rect[]): Landing[] =>
    rects.map((rect) => ({ rect, from: [row, column] }));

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

    test('a range that holds part of a merge cuts it, one that holds it whole or misses it does not', () => {
        const [sheet] = sheetsOf({ merges: ['B2:C3'] });
        expect(cutsMerge(sheet, [1, 1, 1, 1])).toBe(true);
        expect(cutsMerge(sheet, [0, 0, 2, 1])).toBe(true);
        expect(cutsMerge(sheet, [1, 1, 2, 2])).toBe(false);
        expect(cutsMerge(sheet, [0, 0, 4, 4])).toBe(false);
        expect(cutsMerge(sheet, [5, 5, 6, 6])).toBe(false);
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

    test('two cells lie under the same rules when the same rules, of either kind, cover both', () => {
        const [sheet] = sheetsOf({
            records: {
                validation: { v: validation([[0, 0, 1, 0]]) },
                conditionalFormat: { c: colored([[1, 0, 2, 0]]) },
            },
        });
        expect(sameRules(sheet, KINDS, [0, 0], [1, 0])).toBe(false);
        expect(sameRules(sheet, KINDS, [1, 0], [1, 0])).toBe(true);
        expect(sameRules(sheet, KINDS, [2, 0], [0, 0])).toBe(false);
        expect(sameRules(sheet, KINDS, [5, 5], [6, 6])).toBe(true);
        // As many rules over each, but not the same ones.
        const [two] = sheetsOf({
            records: { validation: { a: validation([[0, 0, 0, 0]]), b: validation([[1, 0, 1, 0]]) } },
        });
        expect(sameRules(two, KINDS, [0, 0], [1, 0])).toBe(false);
        expect(sameRules(two, ['conditionalFormat'], [0, 0], [1, 0])).toBe(true);
    });

    test('the kinds of rule near a block are those over its source on one sheet or its target on the other', () => {
        const [source, landing] = sheetsOf(
            { records: { validation: { v: validation([[0, 0, 0, 0]]) } } },
            { records: { conditionalFormat: { c: colored([[9, 9, 9, 9]]) } } },
        );
        expect(ruleKindsNear(source, [0, 0, 1, 1], landing, [0, 0, 1, 1])).toEqual(['validation']);
        expect(ruleKindsNear(source, [1, 1, 2, 2], landing, [8, 8, 9, 9])).toEqual(['conditionalFormat']);
        expect(ruleKindsNear(source, [1, 1, 2, 2], landing, [0, 0, 1, 1])).toEqual([]);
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
        expect(blockRules(sheet, sheet, [...from(0, 0, [2, 2, 2, 2]), ...from(1, 0, [3, 2, 3, 2])], KINDS)).toEqual([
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
        expect(blockRules(sheet, sheet, from(0, 0, [5, 0, 9, 0]), KINDS)).toEqual([]);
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
        const ops = blockRules(source, landing, [...from(0, 0, [1, 1, 2, 1]), ...from(0, 1, [1, 2, 2, 2])], KINDS);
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
        const refused = 'This would split a rule into too many ranges.';
        // Every other row of a column: the rule lands on each, and none join.
        const fits = spread(MAX_RULE_RANGES - 1);
        expect(blockRules(sheet, sheet, from(0, 0, ...spread(MAX_RULE_RANGES)), KINDS)).toBe(refused);
        expect(blockRules(sheet, sheet, from(0, 0, ...fits), KINDS)).toEqual([
            {
                kind: 'record',
                sheet: 's1',
                type: 'validation',
                id: 'v',
                set: validation([[0, 0, 0, 0], ...fits]),
                whole: 1,
            },
        ]);
        // The new rule a landing on another sheet makes holds to the same cap.
        const [source, landing] = sheetsOf({ records: { validation: { v: validation([[0, 0, 0, 0]]) } } }, {});
        const full = spread(MAX_RULE_RANGES);
        expect(blockRules(source, landing, from(0, 0, ...spread(MAX_RULE_RANGES + 1)), KINDS)).toBe(refused);
        expect(blockRules(source, landing, from(0, 0, ...full), KINDS)).toEqual([
            {
                kind: 'record',
                sheet: 's2',
                type: 'validation',
                id: expect.any(String),
                set: validation(full),
                whole: 1,
            },
        ]);
    });
});
