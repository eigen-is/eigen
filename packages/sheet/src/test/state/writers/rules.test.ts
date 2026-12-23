// The rule writers in the editor's terms: a validation rule put on cells, a tick box, a conditional format
// saved or moved, and rules deleted. Each batch is read as the wire reads it and landed on the workbook the context reads.

import { describe, expect, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { MAX_RULE_RANGES } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../../engine/book/handle';
import type { Context } from '../../../state/context';
import type { Apply } from '../../../state/session';
import { deleteRules, insertTickBox, moveRule, saveConditionRule, saveValidation } from '../../../state/writers/rules';
import { listRule, tickBox } from '../factories/validations';
import { writerGrid } from '../factories/writer-grid';

const valuesDown = (sheet: Sheet, c: number, rows: number) => Array.from({ length: rows }, (_, r) => sheet.value(r, c));

// A new rule on one range of the current sheet.
const putRule = (ctx: Context, apply: Apply, rect: Rect, rule: DataValidationRule) =>
    saveValidation(ctx, apply, ctx.currentSheetId, crypto.randomUUID(), [rect], rule);

describe('a validation rule', () => {
    const list = listRule(['a', 'b']);
    const number: DataValidationRule = { type: 'number', condition: 'between', values: [1, 9] };
    const tick = tickBox();
    const rules = (ctx: Context) =>
        ctx.book
            .sheet(ctx.currentSheetId)
            ?.rules('validation')
            .map(([, { ranges, rule }]) => [rule.type, ranges]);

    test('is stored once over its range, whatever its size, and goes last', () => {
        const { ctx, apply, batches } = writerGrid({});
        putRule(ctx, apply, [0, 1, 1_048_575, 1], list);
        putRule(ctx, apply, [0, 3, 0, 3], number);
        expect(rules(ctx)).toEqual([
            ['list', [[0, 1, 1_048_575, 1]]],
            ['number', [[0, 3, 0, 3]]],
        ]);
        expect(batches).toHaveLength(2);
    });

    test('takes its cells out of the rules they had, and drops a rule left with none', () => {
        const { ctx, apply } = writerGrid({});
        putRule(ctx, apply, [0, 0, 9, 0], list);
        putRule(ctx, apply, [3, 0, 3, 0], number);
        expect(rules(ctx)).toEqual([
            [
                'list',
                [
                    [0, 0, 2, 0],
                    [4, 0, 9, 0],
                ],
            ],
            ['number', [[3, 0, 3, 0]]],
        ]);
        putRule(ctx, apply, [0, 0, 9, 0], number);
        expect(rules(ctx)).toEqual([['number', [[0, 0, 9, 0]]]]);
    });

    test('a cut may split a rule up to the ranges a rule may hold, and one past them is refused with a notice', () => {
        const split = (count: number) => {
            const ranges: Rect[] = Array.from({ length: count }, (_, at) => [2 * at, 0, 2 * at, 2]);
            const made = writerGrid({ records: { validation: { v: { ranges, order: 'a0', rule: list } } } });
            putRule(made.ctx, made.apply, [0, 1, 2 * count, 1], number);
            return made;
        };
        const fits = split(MAX_RULE_RANGES / 2);
        expect(rules(fits.ctx)?.map(([type, ranges]) => [type, ranges.length])).toEqual([
            ['list', MAX_RULE_RANGES],
            ['number', 1],
        ]);
        expect(fits.ctx.warning).toBeUndefined();
        const past = split(MAX_RULE_RANGES / 2 + 1);
        expect(rules(past.ctx)?.map(([type, ranges]) => [type, ranges.length])).toEqual([
            ['list', MAX_RULE_RANGES / 2 + 1],
        ]);
        expect(past.batches).toEqual([]);
        expect(past.ctx.warning).toBe('This would split a validation rule into too many ranges.');
    });

    test('a tick box seeds its unchecked value into the empty cells the sheet uses only, keeping what cells hold', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: true, A3: 'note', B4: 1 } });
        putRule(ctx, apply, [0, 0, 1_048_575, 2], tick);
        expect(valuesDown(sheet(), 0, 5)).toEqual([true, false, 'note', false, null]);
        expect(valuesDown(sheet(), 1, 5)).toEqual([false, false, false, 1, null]);
        expect(valuesDown(sheet(), 2, 1)).toEqual([null]);
    });

    test('a tick box seeds an unchecked value that reads as an amount as the text it is named by', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A2: 1 } });
        putRule(ctx, apply, [0, 0, 1, 0], tickBox('€1', '€0'));
        expect(valuesDown(sheet(), 0, 2)).toEqual(['€0', 1]);
    });

    test('a tick box seeds no cell a merge covers, only its top-left', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { B1: 1, C6: 2 }, merges: ['B2:C4'] });
        putRule(ctx, apply, [0, 1, 5, 2], tick);
        expect(valuesDown(sheet(), 1, 6)).toEqual([1, false, null, null, false, false]);
        expect(valuesDown(sheet(), 2, 6)).toEqual([false, null, null, null, false, 2]);
    });

    test('a saved tick box rule leaves the cells somebody cleared empty, and a list made a tick box seeds them', () => {
        const ranges: Rect[] = [[0, 0, 2, 0]];
        const saved = (rule: DataValidationRule) => {
            const { ctx, apply, sheet } = writerGrid({
                cells: { A1: true, A3: false },
                records: { validation: { v: { ranges, order: 'a0', rule } } },
            });
            saveValidation(ctx, apply, 's1', 'v', ranges, { ...tick, help: 'Done?' });
            return valuesDown(sheet(), 0, 3);
        };
        expect(saved(tick)).toEqual([true, null, false]);
        expect(saved(list)).toEqual([true, false, false]);
    });

    test('a rule of another type seeds nothing, nor a tick box over cells that all hold a value or with no unchecked value', () => {
        const { ctx, apply, batches } = writerGrid({ cells: { A1: 1, A2: 2 } });
        putRule(ctx, apply, [0, 0, 3, 0], number);
        putRule(ctx, apply, [0, 0, 1, 0], tick);
        putRule(ctx, apply, [0, 1, 1, 1], tickBox('Done', ''));
        expect(batches.map((ops) => ops.map(({ kind }) => kind))).toEqual([
            ['record'],
            ['record', 'record'],
            ['record'],
        ]);
    });

    test('Insert tick box bounds a whole column to the last row that holds data, and a dragged range is as selected', () => {
        const { ctx, apply } = writerGrid({ cells: { A1: 1, A5: 2 } });
        ctx.selections = [{ row: [0, 1_048_575], column: [1, 1], column_select: true }];
        insertTickBox(ctx, apply);
        ctx.selections = [{ row: [0, 9], column: [3, 3] }];
        insertTickBox(ctx, apply);
        expect(rules(ctx)).toEqual([
            ['tickBox', [[0, 1, 4, 1]]],
            ['tickBox', [[0, 3, 9, 3]]],
        ]);
    });
});

describe('saveValidation', () => {
    const list = listRule(['a', 'b']);
    const number: DataValidationRule = { type: 'number', condition: 'between', values: [1, 9] };
    const tick = tickBox();
    const held = (order: string, ...ranges: Rect[]) => ({ ranges, order, rule: list });

    test('by the id of a rule keeps its place and cuts every other rule from its ranges, in one batch', () => {
        const { ctx, apply, batches, sheet } = writerGrid(
            {},
            { records: { validation: { v: held('a0', [0, 0, 9, 0]), w: held('a1', [0, 1, 9, 2]) } } },
        );
        const ranges: Rect[] = [
            [0, 0, 4, 0],
            [0, 1, 4, 1],
        ];
        expect(saveValidation(ctx, apply, 's2', 'v', ranges, number)).toBe(true);
        expect(sheet('s2').rules('validation')).toEqual([
            ['v', { ranges, order: 'a0', rule: number }],
            ['w', held('a1', [5, 1, 9, 2], [0, 2, 4, 2])],
        ]);
        expect(batches).toHaveLength(1);
    });

    test('by a new id goes last, and a rule left with no cell goes', () => {
        const { ctx, apply, batches, sheet } = writerGrid({
            records: { validation: { v: held('a0', [0, 0, 1, 0], [4, 0, 5, 0]), w: held('a1', [0, 5, 9, 5]) } },
        });
        const ranges: Rect[] = [
            [0, 0, 2, 0],
            [3, 0, 9, 0],
        ];
        expect(saveValidation(ctx, apply, 's1', 'n', ranges, number)).toBe(true);
        expect(
            sheet()
                .rules('validation')
                .map(([id]) => id),
        ).toEqual(['w', 'n']);
        expect(batches).toHaveLength(1);
    });

    test('of a tick box seeds the empty cells of every range once, also where two ranges share cells', () => {
        const { ctx, apply, batches, sheet } = writerGrid({ cells: { A1: true, D6: 1 } });
        const ranges: Rect[] = [
            [0, 0, 2, 0],
            [1, 0, 3, 1],
            [5, 3, 1_048_575, 3],
        ];
        expect(saveValidation(ctx, apply, 's1', 'n', ranges, tick)).toBe(true);
        expect(valuesDown(sheet(), 0, 5)).toEqual([true, false, false, false, null]);
        expect(valuesDown(sheet(), 1, 5)).toEqual([null, false, false, false, null]);
        expect(valuesDown(sheet(), 3, 7)).toEqual([null, null, null, null, null, 1, null]);
        expect(batches).toHaveLength(1);
    });

    test('says false when the cut or the batch is refused, or the sheet is gone', () => {
        const ranges: Rect[] = Array.from({ length: MAX_RULE_RANGES / 2 + 1 }, (_, at) => [2 * at, 0, 2 * at, 2]);
        const { ctx, apply, batches } = writerGrid({ records: { validation: { v: held('a0', ...ranges) } } });
        expect(saveValidation(ctx, apply, 's1', 'n', [[0, 1, 1_048_575, 1]], number)).toBe(false);
        expect(ctx.warning).toBe('This would split a validation rule into too many ranges.');
        expect(saveValidation(ctx, () => false, 's1', 'n', [[0, 5, 0, 5]], number)).toBe(false);
        expect(saveValidation(ctx, apply, 'gone', 'n', [[0, 5, 0, 5]], number)).toBe(false);
        expect(batches).toEqual([]);
    });
});

const bar = (order: string): ConditionalFormatRecord => ({
    type: 'dataBar',
    ranges: [[0, 0, 4, 0]],
    order,
    color: '#60a5fa',
});

describe('saveConditionRule', () => {
    test('makes a rule or replaces the one of its id, whole, each in one batch', () => {
        const { ctx, apply, batches, sheet } = writerGrid({}, {});
        expect(saveConditionRule(ctx, apply, 's2', 'a', bar('a0'))).toBe(true);
        const scale: ConditionalFormatRecord = {
            type: 'colorGradation',
            ranges: [[0, 0, 4, 0]],
            order: 'a1',
            stops: [
                { color: '#ffffff', at: 'min' },
                { color: '#00ff00', at: 'max' },
            ],
        };
        expect(saveConditionRule(ctx, apply, 's2', 'a', scale)).toBe(true);
        expect(sheet('s2').rules('conditionalFormat')).toEqual([['a', scale]]);
        expect(batches).toHaveLength(2);
    });

    test('says false when the batch is refused or the sheet is gone', () => {
        const { ctx, apply, batches } = writerGrid({});
        expect(saveConditionRule(ctx, () => false, 's1', 'a', bar('a0'))).toBe(false);
        expect(saveConditionRule(ctx, apply, 'gone', 'a', bar('a0'))).toBe(false);
        expect(batches).toEqual([]);
    });
});

describe('moveRule', () => {
    // The rules of these order keys, named a, b, c, … and read back first to last, so the winner is last.
    const listed = (...orders: string[]) => {
        const rules = Object.fromEntries(orders.map((order, at) => [String.fromCharCode(97 + at), bar(order)]));
        const { ctx, apply, batches, sheet } = writerGrid({}, { records: { conditionalFormat: rules } });
        return {
            move: (id: string, towards: 'winner' | 'loser') => moveRule(ctx, apply, 's2', id, towards),
            ids: () =>
                sheet('s2')
                    .rules('conditionalFormat')
                    .map(([id]) => id)
                    .join(''),
            batches,
        };
    };

    test('passes one rule towards the winner or the loser, and writes that rule alone', () => {
        const { move, ids, batches } = listed('a0', 'a1', 'a2', 'a3');
        move('b', 'winner');
        expect(ids()).toBe('acbd');
        move('b', 'winner');
        expect(ids()).toBe('acdb');
        move('b', 'loser');
        move('b', 'loser');
        move('b', 'loser');
        expect(ids()).toBe('bacd');
        expect(batches.map((ops) => ops.length)).toEqual([1, 1, 1, 1, 1]);
    });

    test('does nothing at either end, or for a rule that is gone', () => {
        const { move, batches } = listed('a0', 'a1');
        move('b', 'winner');
        move('a', 'loser');
        move('z', 'winner');
        expect(batches).toEqual([]);
    });

    test.each([
        ['b', 'winner', 'acbde'],
        ['d', 'loser', 'abdce'],
        ['a', 'winner', 'bacde'],
        ['e', 'loser', 'abced'],
        ['c', 'loser', 'acbde'],
    ] as const)('over rules that share a key, %s towards the %s, is one batch', (id, towards, after) => {
        const { move, ids, batches } = listed('a0', 'a1', 'a1', 'a1', 'a2');
        move(id, towards);
        expect(ids()).toBe(after);
        expect(batches).toHaveLength(1);
    });

    test('over rules that all share one key is one batch', () => {
        const { move, ids, batches } = listed('a0', 'a0', 'a0');
        move('a', 'winner');
        expect(ids()).toBe('bac');
        expect(batches).toHaveLength(1);
    });
});

describe('deleteRules', () => {
    test('takes rules of a sheet by id, one or several in one batch, and none writes nothing', () => {
        const { ctx, apply, batches, sheet } = writerGrid(
            { records: { conditionalFormat: { z: bar('a0') } } },
            { records: { conditionalFormat: { a: bar('a0'), b: bar('a1'), c: bar('a2') } } },
        );
        const left = () =>
            sheet('s2')
                .rules('conditionalFormat')
                .map(([id]) => id);
        deleteRules(ctx, apply, 's2', 'conditionalFormat', ['a']);
        expect(left()).toEqual(['b', 'c']);
        deleteRules(ctx, apply, 's2', 'conditionalFormat', ['b', 'c']);
        expect(left()).toEqual([]);
        deleteRules(ctx, apply, 's2', 'conditionalFormat', []);
        expect(batches).toHaveLength(2);
        expect(sheet('s1').records('conditionalFormat').size).toBe(1);
    });

    test('takes validation rules by the same call', () => {
        const { ctx, apply, sheet } = writerGrid({
            records: { validation: { v: { ranges: [[0, 0, 4, 0]], order: 'a0', rule: listRule(['a', 'b']) } } },
        });
        deleteRules(ctx, apply, 's1', 'validation', ['v']);
        expect(sheet().records('validation').size).toBe(0);
    });

    test('on a sheet a peer deleted writes nothing', () => {
        const { ctx, apply, batches } = writerGrid({});
        deleteRules(ctx, apply, 'gone', 'conditionalFormat', ['a']);
        expect(batches).toEqual([]);
    });
});
