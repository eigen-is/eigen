// The rule writers in the editor's terms: a validation rule put on cells or taken off, a tick box, and rules deleted.
// Each batch is read as the wire reads it and landed on the workbook the context reads.

import { describe, expect, test } from 'bun:test';
import { MAX_RULE_RANGES } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../../engine/book/handle';
import type { Context } from '../../../state/context';
import { deleteRules, insertTickBox, removeValidation, setValidation } from '../../../state/writers/rules';
import { writerGrid } from '../factories/writer-grid';

const valuesDown = (sheet: Sheet, c: number, rows: number) => Array.from({ length: rows }, (_, r) => sheet.value(r, c));

describe('a validation rule', () => {
    const list = { type: 'dropdown', type2: '', value1: 'a,b', value2: '' };
    const number = { type: 'number', type2: 'between', value1: '1', value2: '9' };
    const tick = { type: 'checkbox', type2: '', value1: 'TRUE', value2: 'FALSE' };
    const rules = (ctx: Context) =>
        ctx.book
            .sheet(ctx.currentSheetId)
            ?.rules('validation')
            .map(([, { ranges, rule }]) => [rule.type, ranges]);

    test('is stored once over its range, whatever its size, and goes last', () => {
        const { ctx, apply, batches } = writerGrid({});
        setValidation(ctx, apply, [0, 1, 1_048_575, 1], list);
        setValidation(ctx, apply, [0, 3, 0, 3], number);
        expect(rules(ctx)).toEqual([
            ['dropdown', [[0, 1, 1_048_575, 1]]],
            ['number', [[0, 3, 0, 3]]],
        ]);
        expect(batches).toHaveLength(2);
    });

    test('takes its cells out of the rules they had, and drops a rule left with none', () => {
        const { ctx, apply } = writerGrid({});
        setValidation(ctx, apply, [0, 0, 9, 0], list);
        setValidation(ctx, apply, [3, 0, 3, 0], number);
        expect(rules(ctx)).toEqual([
            [
                'dropdown',
                [
                    [0, 0, 2, 0],
                    [4, 0, 9, 0],
                ],
            ],
            ['number', [[3, 0, 3, 0]]],
        ]);
        setValidation(ctx, apply, [0, 0, 9, 0], number);
        expect(rules(ctx)).toEqual([['number', [[0, 0, 9, 0]]]]);
    });

    test('a cut may split a rule up to the ranges a rule may hold, and one past them is refused with a notice', () => {
        const split = (count: number) => {
            const ranges: Rect[] = Array.from({ length: count }, (_, at) => [2 * at, 0, 2 * at, 2]);
            const made = writerGrid({ records: { validation: { v: { ranges, order: 'a0', rule: list } } } });
            removeValidation(made.ctx, made.apply, [0, 1, 2 * count, 1]);
            setValidation(made.ctx, made.apply, [0, 1, 2 * count, 1], number);
            return made;
        };
        const fits = split(MAX_RULE_RANGES / 2);
        expect(rules(fits.ctx)?.map(([type, ranges]) => [type, ranges.length])).toEqual([
            ['dropdown', MAX_RULE_RANGES],
            ['number', 1],
        ]);
        expect(fits.ctx.warning).toBeUndefined();
        const past = split(MAX_RULE_RANGES / 2 + 1);
        expect(rules(past.ctx)?.map(([type, ranges]) => [type, ranges.length])).toEqual([
            ['dropdown', MAX_RULE_RANGES / 2 + 1],
        ]);
        expect(past.batches).toEqual([]);
        expect(past.ctx.warning).toBe('This would split a validation rule into too many ranges.');
    });

    test('is taken off its cells, and a removal over no rule writes nothing', () => {
        const { ctx, apply, batches } = writerGrid({});
        setValidation(ctx, apply, [0, 0, 4, 1], number);
        removeValidation(ctx, apply, [0, 1, 4, 1]);
        expect(rules(ctx)).toEqual([['number', [[0, 0, 4, 0]]]]);
        removeValidation(ctx, apply, [0, 5, 4, 5]);
        expect(batches).toHaveLength(2);
    });

    test('a tick box seeds its unchecked value into the empty cells the sheet uses only, keeping what cells hold', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { A1: true, A3: 'note', B4: 1 } });
        setValidation(ctx, apply, [0, 0, 1_048_575, 2], tick);
        expect(valuesDown(sheet(), 0, 5)).toEqual([true, false, 'note', false, null]);
        expect(valuesDown(sheet(), 1, 5)).toEqual([false, false, false, 1, null]);
        expect(valuesDown(sheet(), 2, 1)).toEqual([null]);
    });

    test('a tick box seeds no cell a merge covers, only its top-left', () => {
        const { ctx, apply, sheet } = writerGrid({ cells: { B1: 1, C6: 2 }, merges: ['B2:C4'] });
        setValidation(ctx, apply, [0, 1, 5, 2], tick);
        expect(valuesDown(sheet(), 1, 6)).toEqual([1, false, null, null, false, false]);
        expect(valuesDown(sheet(), 2, 6)).toEqual([false, null, null, null, false, 2]);
    });

    test('a rule of another type seeds nothing, and neither does a tick box over cells that all hold a value', () => {
        const { ctx, apply, batches } = writerGrid({ cells: { A1: 1, A2: 2 } });
        setValidation(ctx, apply, [0, 0, 3, 0], number);
        setValidation(ctx, apply, [0, 0, 1, 0], tick);
        expect(batches.map((ops) => ops.map(({ kind }) => kind))).toEqual([['record'], ['record', 'record']]);
    });

    test('Insert tick box bounds a whole column to the last row that holds data, and a dragged range is as selected', () => {
        const { ctx, apply } = writerGrid({ cells: { A1: 1, A5: 2 } });
        ctx.selections = [{ row: [0, 1_048_575], column: [1, 1], column_select: true }];
        insertTickBox(ctx, apply);
        ctx.selections = [{ row: [0, 9], column: [3, 3] }];
        insertTickBox(ctx, apply);
        expect(rules(ctx)).toEqual([
            ['checkbox', [[0, 1, 4, 1]]],
            ['checkbox', [[0, 3, 9, 3]]],
        ]);
    });
});

describe('deleteRules', () => {
    const bar = (order: string): ConditionalFormatRecord => ({
        type: 'dataBar',
        ranges: [[0, 0, 4, 0]],
        order,
        format: ['#60a5fa'],
    });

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
        const rule = { type: 'dropdown', type2: '', value1: 'a,b', value2: '' };
        const { ctx, apply, sheet } = writerGrid({
            records: { validation: { v: { ranges: [[0, 0, 4, 0]], order: 'a0', rule } } },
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
