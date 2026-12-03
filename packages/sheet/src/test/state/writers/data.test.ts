// The data writers in the editor's terms: a sort of the selection or of a range by its keys, a filter made, cleared and
// set on a column, a validation rule put on cells or taken off, a tick box, and conditional-format rules added and
// deleted. Each batch is read as the wire reads it and landed on the workbook the context reads; a sort's intent is
// built over that workbook as the worker builds it.

import { describe, expect, test } from 'bun:test';
import { MAX_RULE_RANGES } from '@workspace/lib/sheets';
import type { Op, Rect } from '@workspace/lib/sheets/ops';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Intent } from '../../../engine/book/derive';
import { deriveOps } from '../../../engine/book/derive';
import type { Sheet } from '../../../engine/book/handle';
import type { Workbook } from '../../../engine/book/workbook';
import type { Context } from '../../../state/context';
import type { ConditionRulesProps, Selection } from '../../../state/types';
import {
    addConditionRule,
    addPresetRule,
    clearFilter,
    createFilter,
    deleteRules,
    filterColumn,
    insertTickBox,
    removeValidation,
    setValidation,
    sortRange,
    sortSelection,
} from '../../../state/writers/data';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

// A grid that may edit over a workbook: each batch is read as the wire reads it and landed, and each intent is built
// over the workbook and landed the same way.
function grid(...specs: SheetSpec[]) {
    const book: Workbook = workbookOf(...specs);
    book.engine.recalc();
    const ctx: Context = bookContext(book, { allowEdit: true });
    const batches: Op[][] = [];
    const intents: Intent[] = [];
    const land = (ops: Op[]) => {
        const batch = readEntry(JSON.stringify({ g: book.g, now: 45_000, seed: 1, ops }));
        if (!batch) throw new Error(`no batch on the wire: ${JSON.stringify(ops)}`);
        batches.push(ops);
        applyOps(book, batch.ops);
        book.engine.recalc();
        return true;
    };
    const derive = (intent: Intent) => {
        intents.push(intent);
        const ops = deriveOps(reader(book), intent);
        if (ops.length > 0) land(ops);
    };
    const sheet = () => reader(book).sheets()[0];
    const column = (c: number, rows: number) => Array.from({ length: rows }, (_, r) => sheet().display(r, c));
    return { ctx, apply: land, derive, batches, intents, sheet, column };
}

const select = (ctx: Context, row: [number, number], column: [number, number], whole: Partial<Selection> = {}) => {
    ctx.selections = [{ row, column, row_focus: row[0], column_focus: column[0], ...whole }];
};

describe('a sort', () => {
    const letters: SheetSpec = { cells: { A1: 'b', B1: 2, A2: 'c', B2: 3, A3: 'a', B3: 1 } };

    test('of the selection orders its rows by its first column, either way', () => {
        const { ctx, derive, column } = grid(letters);
        select(ctx, [0, 2], [0, 1]);
        sortSelection(ctx, derive, true);
        expect([column(0, 3), column(1, 3)]).toEqual([
            ['a', 'b', 'c'],
            ['1', '2', '3'],
        ]);
        sortSelection(ctx, derive, false);
        expect(column(0, 3)).toEqual(['c', 'b', 'a']);
    });

    test('of several selected ranges does nothing', () => {
        const { ctx, derive, intents } = grid(letters);
        ctx.selections = [
            { row: [0, 2], column: [0, 0] },
            { row: [0, 2], column: [1, 1] },
        ];
        sortSelection(ctx, derive, true);
        expect(intents).toEqual([]);
    });

    test('of whole columns stops at the last row and column the sheet uses', () => {
        const { ctx, derive, intents } = grid(letters);
        select(ctx, [0, 1_048_575], [0, 4], { column_select: true });
        sortSelection(ctx, derive, true);
        expect(intents.map(({ rect }) => rect)).toEqual([[0, 0, 2, 1]]);
    });

    test('with a header row leaves that row in place and sorts by every key in turn', () => {
        const spec: SheetSpec = { cells: { A1: 'Name', B1: 'Qty', A2: 'b', B2: 1, A3: 'a', B3: 2, A4: 'b', B4: 0 } };
        const { ctx, derive, column, intents } = grid(spec);
        sortRange(
            ctx,
            derive,
            [0, 0, 3, 1],
            [
                { column: 0, ascending: true },
                { column: 1, ascending: false },
            ],
            true,
        );
        expect(intents[0].rect).toEqual([1, 0, 3, 1]);
        expect([column(0, 4), column(1, 4)]).toEqual([
            ['Name', 'a', 'b', 'b'],
            ['Qty', '2', '1', '0'],
        ]);
    });

    test('moves a formula with its row, which reads the cells beside where it lands', () => {
        const spec: SheetSpec = { cells: { A1: 3, B1: '=A1*10', A2: 1, B2: '=A2*10', A3: 2, B3: '=A3*10' } };
        const { ctx, derive, column } = grid(spec);
        sortRange(ctx, derive, [0, 0, 2, 1], [{ column: 0, ascending: true }]);
        expect(column(1, 3)).toEqual(['10', '20', '30']);
    });

    test('of a range a merge touches is refused with a notice, and no intent goes', () => {
        const { ctx, derive, intents } = grid({ ...letters, merges: ['B2:B3'] });
        sortRange(ctx, derive, [0, 0, 2, 1], [{ column: 0, ascending: true }]);
        expect(intents).toEqual([]);
        expect(ctx.warning).toBe("A range with merged cells can't be sorted.");
    });

    test('of an empty range, or of a header alone, does nothing', () => {
        const { ctx, derive, intents } = grid(letters);
        sortRange(ctx, derive, [5, 0, 9, 1], [{ column: 0, ascending: true }]);
        sortRange(ctx, derive, [0, 0, 0, 1], [{ column: 0, ascending: true }], true);
        expect(intents).toEqual([]);
    });
});

//      A    B       C     D
// 1
// 2         Name    Qty   Note
// 3         pear    3     x
// 4         apple   1
// 5         fig     2     z
// 6
// 7                       far
const TABLE: SheetSpec = {
    cells: {
        B2: 'Name',
        C2: 'Qty',
        D2: 'Note',
        B3: 'pear',
        C3: 3,
        D3: 'x',
        B4: 'apple',
        C4: 1,
        B5: 'fig',
        C5: 2,
        D5: 'z',
        D7: 'far',
    },
};
const WHOLE: Rect = [1, 1, 4, 3];

describe('a filter', () => {
    const made = (spec: SheetSpec, row: [number, number], column: [number, number]) => {
        const { ctx, apply, sheet } = grid(spec);
        select(ctx, row, column);
        createFilter(ctx, apply);
        const [filter] = sheet().records('filter').values();
        return { ctx, rect: filter?.rect };
    };

    test('made on a single cell takes the table around it, from inside, its header or its last row', () => {
        expect(made(TABLE, [2, 2], [2, 2]).rect).toEqual(WHOLE);
        expect(made(TABLE, [1, 1], [3, 3]).rect).toEqual(WHOLE);
        expect(made(TABLE, [4, 4], [3, 3]).rect).toEqual(WHOLE);
    });

    test('becomes the selection', () => {
        const { ctx } = made(TABLE, [2, 2], [2, 2]);
        expect(ctx.selections?.map(({ row, column }) => [row, column])).toEqual([
            [
                [1, 4],
                [1, 3],
            ],
        ]);
    });

    test('takes a row hidden by hand into the table, and an empty cell alone filters itself', () => {
        expect(made({ ...TABLE, rows: [[[3, 3], { hidden: 1 }]] }, [1, 1], [1, 1]).rect).toEqual(WHOLE);
        expect(made(TABLE, [7, 7], [0, 0]).rect).toEqual([7, 0, 7, 0]);
    });

    test('made on one row keeps its columns and takes the rows of its table below; two rows stay as selected', () => {
        const titled: SheetSpec = { cells: { ...TABLE.cells, B1: 'Fruit' } };
        expect(made(titled, [1, 1], [2, 3]).rect).toEqual([1, 2, 4, 3]);
        expect(made(TABLE, [5, 5], [0, 3]).rect).toEqual([5, 0, 6, 3]);
        expect(made(TABLE, [7, 7], [0, 3]).rect).toEqual([7, 0, 7, 3]);
        expect(made(TABLE, [2, 3], [1, 2]).rect).toEqual([2, 1, 3, 2]);
    });

    test('is not made from several ranges', () => {
        const { ctx, apply, batches } = grid(TABLE);
        ctx.selections = [
            { row: [1, 1], column: [1, 1] },
            { row: [3, 3], column: [3, 3] },
        ];
        createFilter(ctx, apply);
        expect(batches).toEqual([]);
    });

    test("hides a column's rows, shows them again, and clearing the filter takes its columns too", () => {
        const { ctx, apply, sheet } = grid(TABLE);
        select(ctx, [2, 2], [1, 1]);
        createFilter(ctx, apply);
        filterColumn(ctx, apply, 1, [4, 2]);
        expect([1, 2, 3, 4].map((row) => sheet().row(row).filtered)).toEqual([undefined, 1, undefined, 1]);
        expect([...sheet().records('filterColumn').values()].map(({ rows }) => rows)).toEqual([
            [
                [2, 2],
                [4, 4],
            ],
        ]);
        filterColumn(ctx, apply, 1, [3, 4]);
        expect([...sheet().records('filterColumn').values()].map(({ rows }) => rows)).toEqual([[[3, 4]]]);
        filterColumn(ctx, apply, 1, []);
        expect(sheet().records('filterColumn').size).toBe(0);
        filterColumn(ctx, apply, 2, [2]);
        clearFilter(ctx, apply);
        expect([sheet().records('filter').size, sheet().records('filterColumn').size]).toEqual([0, 0]);
        expect(sheet().row(2).filtered).toBeUndefined();
    });

    test('keeps a condition that hides no row, and a row hidden by hand stays hidden as the filter goes', () => {
        const { ctx, apply, sheet } = grid({ ...TABLE, rows: [[[3, 3], { hidden: 1 }]] });
        select(ctx, [2, 2], [1, 1]);
        createFilter(ctx, apply);
        filterColumn(ctx, apply, 2, [], { name: 'greaterThan', values: ['0'] });
        expect([...sheet().records('filterColumn').values()]).toMatchObject([
            { column: 2, rows: [], condition: { name: 'greaterThan', values: ['0'] } },
        ]);
        clearFilter(ctx, apply);
        expect(sheet().row(3).hidden).toBe(1);
    });

    test('set on one column by two tabs at once is one record, the last write', () => {
        const { ctx, apply, sheet } = grid(TABLE);
        select(ctx, [2, 2], [1, 1]);
        createFilter(ctx, apply);
        const held: Op[][] = [];
        filterColumn(ctx, (ops) => held.push(ops) > 0, 1, [2]);
        filterColumn(ctx, (ops) => held.push(ops) > 0, 1, [3]);
        for (const ops of held) apply(ops);
        expect([...sheet().records('filterColumn').values()].map(({ column, rows }) => [column, rows])).toEqual([
            [1, [[3, 3]]],
        ]);
    });

    test('on the column a line insert or delete moved another column onto keeps both columns', () => {
        const columns = (sheet: Sheet) => [...sheet.records('filterColumn').values()].map(({ column }) => column);
        const inserted = grid(TABLE);
        select(inserted.ctx, [2, 2], [1, 1]);
        createFilter(inserted.ctx, inserted.apply);
        filterColumn(inserted.ctx, inserted.apply, 2, [2]);
        inserted.apply([{ kind: 'lines', sheet: inserted.sheet().id, rows: false, insert: true, spans: [[2, 2]] }]);
        filterColumn(inserted.ctx, inserted.apply, 2, [3]);
        expect(columns(inserted.sheet()).sort()).toEqual([2, 3]);
        const deleted = grid(TABLE);
        select(deleted.ctx, [2, 2], [1, 1]);
        createFilter(deleted.ctx, deleted.apply);
        filterColumn(deleted.ctx, deleted.apply, 2, [2]);
        deleted.apply([{ kind: 'lines', sheet: deleted.sheet().id, rows: false, insert: false, spans: [[1, 1]] }]);
        filterColumn(deleted.ctx, deleted.apply, 2, [3]);
        expect(columns(deleted.sheet()).sort()).toEqual([1, 2]);
    });

    test('lists each hidden row once, in runs', () => {
        const { ctx, apply, sheet } = grid(TABLE);
        select(ctx, [2, 2], [1, 1]);
        createFilter(ctx, apply);
        filterColumn(ctx, apply, 1, [3, 2, 2, 3]);
        expect([...sheet().records('filterColumn').values()].map(({ rows }) => rows)).toEqual([[[2, 3]]]);
    });

    test('of a column with no filter on the sheet writes nothing', () => {
        const { ctx, apply, batches } = grid(TABLE);
        filterColumn(ctx, apply, 1, [2]);
        clearFilter(ctx, apply);
        expect(batches).toEqual([]);
    });
});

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
        const { ctx, apply, batches } = grid({});
        setValidation(ctx, apply, [0, 1, 1_048_575, 1], list);
        setValidation(ctx, apply, [0, 3, 0, 3], number);
        expect(rules(ctx)).toEqual([
            ['dropdown', [[0, 1, 1_048_575, 1]]],
            ['number', [[0, 3, 0, 3]]],
        ]);
        expect(batches).toHaveLength(2);
    });

    test('takes its cells out of the rules they had, and drops a rule left with none', () => {
        const { ctx, apply } = grid({});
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
            const made = grid({ records: { validation: { v: { ranges, order: 'a0', rule: list } } } });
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
        const { ctx, apply, batches } = grid({});
        setValidation(ctx, apply, [0, 0, 4, 1], number);
        removeValidation(ctx, apply, [0, 1, 4, 1]);
        expect(rules(ctx)).toEqual([['number', [[0, 0, 4, 0]]]]);
        removeValidation(ctx, apply, [0, 5, 4, 5]);
        expect(batches).toHaveLength(2);
    });

    test('a tick box seeds its unchecked value into the empty cells the sheet uses only, keeping what cells hold', () => {
        const { ctx, apply, sheet } = grid({ cells: { A1: true, A3: 'note', B4: 1 } });
        setValidation(ctx, apply, [0, 0, 1_048_575, 2], tick);
        expect(valuesDown(sheet(), 0, 5)).toEqual([true, false, 'note', false, null]);
        expect(valuesDown(sheet(), 1, 5)).toEqual([false, false, false, 1, null]);
        expect(valuesDown(sheet(), 2, 1)).toEqual([null]);
    });

    test('a tick box seeds no cell a merge covers, only its top-left', () => {
        const { ctx, apply, sheet } = grid({ cells: { B1: 1, C6: 2 }, merges: ['B2:C4'] });
        setValidation(ctx, apply, [0, 1, 5, 2], tick);
        expect(valuesDown(sheet(), 1, 6)).toEqual([1, false, null, null, false, false]);
        expect(valuesDown(sheet(), 2, 6)).toEqual([false, null, null, null, false, 2]);
    });

    test('a rule of another type seeds nothing, and neither does a tick box over cells that all hold a value', () => {
        const { ctx, apply, batches } = grid({ cells: { A1: 1, A2: 2 } });
        setValidation(ctx, apply, [0, 0, 3, 0], number);
        setValidation(ctx, apply, [0, 0, 1, 0], tick);
        expect(batches.map((ops) => ops.map(({ kind }) => kind))).toEqual([['record'], ['record', 'record']]);
    });

    test('Insert tick box bounds a whole column to the last row that holds data, and a dragged range is as selected', () => {
        const { ctx, apply } = grid({ cells: { A1: 1, A5: 2 } });
        select(ctx, [0, 1_048_575], [1, 1], { column_select: true });
        insertTickBox(ctx, apply);
        select(ctx, [0, 9], [3, 3]);
        insertTickBox(ctx, apply);
        expect(rules(ctx)).toEqual([
            ['checkbox', [[0, 1, 4, 1]]],
            ['checkbox', [[0, 3, 9, 3]]],
        ]);
    });
});

describe('a conditional-format rule', () => {
    const dialog = (change: Partial<ConditionRulesProps>): ConditionRulesProps => ({
        rulesType: 'greaterThan',
        rulesValue: '5',
        textColor: { check: false, color: '#000000' },
        cellColor: { check: true, color: '#00ff00' },
        betweenValue: { value1: '', value2: '' },
        dateValue: '',
        repeatValue: '0',
        projectValue: '10',
        ...change,
    });
    const cf = (ctx: Context) => ctx.book.sheet(ctx.currentSheetId)?.rules('conditionalFormat') ?? [];

    test("is added over the selection with the dialog's value and colors, last", () => {
        const { ctx, apply } = grid({ cells: { A1: 9 } });
        ctx.selections = [
            { row: [0, 2], column: [0, 0] },
            { row: [5, 5], column: [2, 3] },
        ];
        addConditionRule(ctx, apply, dialog({}));
        addConditionRule(ctx, apply, dialog({ rulesType: 'between', betweenValue: { value1: '1', value2: '3' } }));
        expect(cf(ctx).map(([, rule]) => rule)).toMatchObject([
            {
                type: 'default',
                ranges: [
                    [0, 0, 2, 0],
                    [5, 2, 5, 3],
                ],
                format: { textColor: null, cellColor: '#00ff00' },
                conditionName: 'greaterThan',
                conditionValue: ['5'],
            },
            { conditionName: 'between', conditionValue: ['1', '3'] },
        ]);
    });

    test('with a value typed with = is a formula rule that reads the cell, as Excel writes it', () => {
        const { ctx, apply } = grid({ cells: { A1: 4, B2: 5, B3: 3 } });
        select(ctx, [1, 2], [1, 1]);
        addConditionRule(ctx, apply, dialog({ rulesValue: '=$A$1' }));
        expect(cf(ctx).map(([, rule]) => rule)).toMatchObject([
            { conditionName: 'formula', conditionValue: ['=RC>R1C1'] },
        ]);
        addConditionRule(ctx, apply, dialog({ rulesType: 'equal', rulesValue: 'FY2024' }));
        expect(cf(ctx)[1][1]).toMatchObject({ conditionName: 'equal', conditionValue: ['FY2024'] });
    });

    test('over several ranges reads a typed reference from the top-left of the first', () => {
        const { ctx, apply } = grid({ cells: { A1: 4 } });
        ctx.selections = [
            { row: [3, 4], column: [2, 2] },
            { row: [0, 1], column: [1, 1] },
        ];
        addConditionRule(ctx, apply, dialog({ rulesValue: '=A1' }));
        expect(cf(ctx).map(([, rule]) => rule)).toMatchObject([
            { conditionName: 'formula', conditionValue: ['=RC>R[-3]C[-2]'] },
        ]);
    });

    test('goes after the rules the sheet has, whatever order its validation rules hold', () => {
        const { ctx, apply } = grid({
            records: {
                conditionalFormat: {
                    old: {
                        type: 'colorGradation',
                        ranges: [[0, 0, 0, 0]],
                        order: 'a5',
                        format: ['#ffffff', '#000000'],
                    },
                },
                validation: {
                    v: {
                        ranges: [[9, 9, 9, 9]],
                        order: 'a0',
                        rule: { type: 'number', type2: 'between', value1: '1', value2: '9' },
                    },
                },
            },
        });
        select(ctx, [0, 4], [0, 0]);
        addPresetRule(ctx, apply, 'solidColorDataBar_1');
        addConditionRule(ctx, apply, dialog({}));
        expect(cf(ctx).map(([id, { type }]) => (id === 'old' ? id : type))).toEqual(['old', 'dataBar', 'default']);
    });

    test('a preset adds a color scale or a data bar over the selection, and an unknown preset nothing', () => {
        const { ctx, apply, batches } = grid({});
        select(ctx, [0, 4], [0, 0]);
        addPresetRule(ctx, apply, 'colorGradation_7');
        addPresetRule(ctx, apply, 'solidColorDataBar_1');
        addPresetRule(ctx, apply, 'colorGradation_99');
        expect(cf(ctx).map(([, { type, ranges }]) => [type, ranges])).toEqual([
            ['colorGradation', [[0, 0, 4, 0]]],
            ['dataBar', [[0, 0, 4, 0]]],
        ]);
        expect(batches).toHaveLength(2);
    });

    test('rules are deleted by id, one or every rule of the sheet in one batch', () => {
        const { ctx, apply, batches } = grid({});
        select(ctx, [0, 4], [0, 0]);
        for (const preset of ['colorGradation_1', 'colorGradation_2', 'solidColorDataBar_2']) {
            addPresetRule(ctx, apply, preset);
        }
        const [first, ...rest] = cf(ctx).map(([id]) => id);
        deleteRules(ctx, apply, [first]);
        expect(cf(ctx).map(([id]) => id)).toEqual(rest);
        deleteRules(ctx, apply, rest);
        expect(cf(ctx)).toEqual([]);
        deleteRules(ctx, apply, []);
        expect(batches).toHaveLength(5);
    });
});
