import { describe, expect, it } from 'bun:test';
import { sheetFinder, storedText } from '@workspace/formula/text';
import type { SingleRange } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, DefaultRuleRecord, Rect } from '@workspace/lib/sheets/ops';
import { applyOps } from '../../../engine/book/apply-ops';
import type { RuleAsk } from '../../../engine/book/book-worker';
import type { Context } from '../../../state/context';
import { handleCopy } from '../../../state/events/copy';
import { consumePendingCopy } from '../../../state/modules/clipboard';
import { conditionalStyles } from '../../../state/modules/condition-format';
import { getFilterColumnColors } from '../../../state/modules/filter-menu';
import { RuleAnswers } from '../../../state/rule-answers';
import { settleView } from '../../../state/view';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import type { SheetsContext } from '../factories/context';
import { workbookContextFactory } from '../factories/context';
import { bookOf } from '../factories/old-book';
import { formatsOf } from '../factories/validations';

// The book as a commit rebuilds it from the sheets the writers wrote.
function commit(ctx: SheetsContext) {
    ctx.book = bookOf(ctx.sheets);
}

function ctxWithRules(): SheetsContext {
    const ctx = workbookContextFactory();
    for (const [at, sheet] of ctx.sheets.entries()) {
        sheet.name = `Sheet${at + 1}`;
        sheet.data = numberRows([[1, 2]]);
        sheet.conditionalFormats = formatsOf([
            {
                type: 'default',
                ranges: [{ row: [0, 3], column: [0, 3] }],
                look: { bg: '#ff0000' },
                conditionName: 'greaterThan',
                conditionRange: [],
                conditionValue: ['0'],
            },
        ]);
    }
    commit(ctx);
    return ctx;
}

// The cells of the sheet's top-left corner that a rule styles.
const styled = (ctx: SheetsContext) => Object.keys(conditionalStyles(ctx, [[0, 0, 20, 10]])).sort();

describe('state/condition-format — conditionalStyles', () => {
    it("reads the book's values and rules, so a sheet written since paints once the book is rebuilt", () => {
        const ctx = ctxWithRules();
        ctx.sheets[0].data = numberRows([[0, 5, 6]]);
        ctx.sheets[1].conditionalFormats = {};
        expect(styled(ctx)).toEqual(['0_0', '0_1']);
        commit(ctx);
        expect(styled(ctx)).toEqual(['0_1', '0_2']);
        ctx.currentSheetId = 'id_2';
        expect(styled(ctx)).toEqual([]);
    });

    it('styles nothing on a sheet the book does not hold', () => {
        const ctx = ctxWithRules();
        ctx.currentSheetId = 'gone';
        expect(styled(ctx)).toEqual([]);
    });
});

// Values for 'Sheet1'!A1:D6; 'Data'!A1:B2 is [[1, 0], [0, 1]].
const GRID = [
    [1, 5, 0, 1],
    [3, 2, 0, 2],
    [4, 0, 0, 0],
    [3, 7, 0, 0],
    [0, 1, 0, 0],
    [6, 3, 0, 0],
];

function numberRows(rows: number[][]) {
    return rows.map((row) => row.map((v) => ({ v, m: String(v), ct: { t: 'n', fa: 'General' } })));
}

function keyAt(typed: string, { row, column }: SingleRange, sheets: readonly { id?: string; name: string }[]): string {
    const named = sheets.map(({ id, name }) => ({ id: id ?? name, name }));
    const key = storedText(typed, row[0], column[0], sheetFinder(named));
    if (typeof key !== 'string') throw new Error(key.reason);
    return key;
}

const range = (r0: number, r1: number, c0: number, c1: number): SingleRange => ({ row: [r0, r1], column: [c0, c1] });

// The cells a single formula rule paints, sorted, the formula typed at the first range's top-left as its key.
function painted(formula: string, ranges: SingleRange[]): string[] {
    const ctx = workbookContextFactory();
    ctx.sheets[0].name = 'Sheet1';
    ctx.sheets[0].data = numberRows(GRID);
    ctx.sheets[1].name = 'Data';
    ctx.sheets[1].data = numberRows([
        [1, 0],
        [0, 1],
    ]);
    ctx.sheets[0].conditionalFormats = formatsOf([
        {
            type: 'default',
            ranges,
            look: { bg: '#ff0000' },
            conditionName: 'formula',
            conditionRange: [],
            conditionValue: [keyAt(formula, ranges[0], ctx.sheets)],
        },
    ]);
    commit(ctx);
    return styled(ctx);
}

describe('state/condition-format — formula rules resolve relative refs per cell', () => {
    it('shifts a relative ref along both axes', () => {
        expect(painted('=A1>2', [range(0, 5, 0, 1)])).toEqual(['0_1', '1_0', '2_0', '3_0', '3_1', '5_0', '5_1']);
    });

    it('keeps an absolute column and shifts the row', () => {
        expect(painted('=$A1>2', [range(0, 5, 0, 2)])).toEqual([
            '1_0',
            '1_1',
            '1_2',
            '2_0',
            '2_1',
            '2_2',
            '3_0',
            '3_1',
            '3_2',
            '5_0',
            '5_1',
            '5_2',
        ]);
    });

    it('keeps an absolute row and shifts the column', () => {
        expect(painted('=A$1>2', [range(0, 1, 0, 3)])).toEqual(['0_1', '1_1']);
    });

    it('never moves a fully absolute ref', () => {
        expect(painted('=$D$1>0', [range(0, 1, 0, 1)])).toEqual(['0_0', '0_1', '1_0', '1_1']);
        expect(painted('=A1>=$D$2', [range(0, 5, 0, 1)])).toEqual([
            '0_1',
            '1_0',
            '1_1',
            '2_0',
            '3_0',
            '3_1',
            '5_0',
            '5_1',
        ]);
    });

    it('grows a range with one absolute and one relative leg', () => {
        expect(painted('=SUM($A$1:A1)>5', [range(0, 5, 0, 0)])).toEqual(['2_0', '3_0', '4_0', '5_0']);
    });

    it('slides a fully relative range and holds a fully absolute one', () => {
        expect(painted('=SUM(A1:B1)>6', [range(0, 5, 0, 0)])).toEqual(['3_0', '5_0']);
        expect(painted('=COUNTIF($A$1:$A$6,A1)>1', [range(0, 5, 0, 0)])).toEqual(['1_0', '3_0']);
    });

    it('shifts a whole-column range by column only', () => {
        expect(painted('=COUNTIF(A:A,A1)>1', [range(0, 5, 0, 1)])).toEqual(['1_0', '3_0']);
    });

    it('mixes absolute and relative legs inside one function call', () => {
        expect(painted('=AND($A1>2,B$2=2)', [range(0, 5, 0, 1)])).toEqual(['1_0', '2_0', '3_0', '5_0']);
    });

    it('shifts a sheet-qualified ref', () => {
        expect(painted('=Data!A1>0', [range(0, 1, 0, 1)])).toEqual(['0_0', '1_1']);
    });

    it('leaves reference-shaped text inside a string literal alone', () => {
        expect(painted('=IF(A1>2,"B1","x")="B1"', [range(0, 5, 0, 0)])).toEqual(['1_0', '2_0', '3_0', '5_0']);
    });

    it('anchors every range of a rule at the first range top-left', () => {
        expect(painted('=A1>2', [range(0, 1, 0, 0), range(3, 4, 1, 1)])).toEqual(['1_0', '3_1']);
    });

    it('paints nothing for a formula that does not parse', () => {
        expect(painted('=A1>', [range(0, 5, 0, 1)])).toEqual([]);
    });
});

const RED = '#ff0000';
const GREEN = '#00ff00';
const BLUE = '#0000ff';
const A1_TO_A3: Rect = [0, 0, 2, 0];

const over = (value: string, cellColor: string, order: string, ...ranges: Rect[]): DefaultRuleRecord => ({
    type: 'default',
    ranges,
    order,
    look: { bg: cellColor },
    conditionName: 'greaterThan',
    conditionValue: [value],
});

// A scale over A1:A3 from `lowest` to `highest`.
const scaleOf = (lowest: string, highest: string): ConditionalFormatRecord => ({
    type: 'colorGradation',
    ranges: [A1_TO_A3],
    order: 'a1',
    stops: [
        { color: lowest, at: 'min' },
        { color: highest, at: 'max' },
    ],
});
const scale = scaleOf(RED, GREEN);

// A1:A3 holds 1, 2 and 3 and so does B1:B3, on a sheet with a rule that colors what is over `value` in column A red.
const book = (value = '1') => {
    const cells = { A1: 1, A2: 2, A3: 3, B1: 1, B2: 2, B3: 3 };
    const conditionalFormat = { held: over(value, RED, 'a1', A1_TO_A3) };
    return workbookOf({ cells, records: { conditionalFormat } }, { cells });
};

const draftOf = (id: string, rule: ConditionalFormatRecord, sheetId = 's1') => ({ sheetId, id, rule });

// Each styled cell's fill as a paint reads it, the draft passed as the canvas passes it.
const fills = (ctx: Context) =>
    Object.fromEntries(
        Object.entries(conditionalStyles(ctx, [[0, 0, 9, 9]], undefined, ctx.draftRule)).map(([cell, style]) => [
            cell,
            style.bg,
        ]),
    );

describe('state/condition-format — the rule an editor still holds', () => {
    it('colors its cells for the reader that passes it, and for no other', () => {
        const draftRule = draftOf('new', over('2', BLUE, 'a2', [0, 1, 2, 1]));
        const ctx = bookContext(book(), { draftRule });
        expect(fills(ctx)).toEqual({ '1_0': RED, '2_0': RED, '2_1': BLUE });
        expect(Object.keys(conditionalStyles(ctx, [[0, 0, 9, 9]]))).toEqual(['1_0', '2_0']);
    });

    it('is in no copy and in no color of the filter menu', () => {
        const draftRule = draftOf('new', over('0', BLUE, 'a2', A1_TO_A3));
        const selections = [{ row: [0, 2], column: [0, 0], row_focus: 0, column_focus: 0 }];
        const ctx = bookContext(book('2'), { draftRule, selections });
        handleCopy(ctx);
        const copied = consumePendingCopy()?.html;
        expect(copied).toContain(RED);
        expect(copied).not.toContain(BLUE);
        const offered = JSON.stringify(getFilterColumnColors(ctx, 0, 0, 2));
        expect(offered).toContain(RED);
        expect(offered).not.toContain(BLUE);
    });

    it('stands in for the rule it edits, on the ranges that rule has left too', () => {
        const ctx = bookContext(book(), { draftRule: draftOf('held', over('0', BLUE, 'a1', [0, 1, 0, 1])) });
        expect(fills(ctx)).toEqual({ '0_1': BLUE });
    });

    it('yields to a rule later in the order, and wins over an earlier one', () => {
        const ctx = bookContext(book());
        ctx.draftRule = draftOf('new', over('0', BLUE, 'a0', A1_TO_A3));
        expect(fills(ctx)).toEqual({ '0_0': BLUE, '1_0': RED, '2_0': RED });
        ctx.draftRule = draftOf('new', over('2', BLUE, 'a2', A1_TO_A3));
        expect(fills(ctx)).toEqual({ '1_0': RED, '2_0': BLUE });
    });

    it('colors no cell of another sheet', () => {
        const ctx = bookContext(book(), { draftRule: draftOf('held', over('0', BLUE, 'a1', A1_TO_A3)) });
        ctx.currentSheetId = 's2';
        expect(fills(ctx)).toEqual({});
    });

    it('counts a scale again once a value under it changes, and so does the rule it stands in for', () => {
        const workbook = workbookOf({
            cells: { A1: 1, A2: 2, A3: 3 },
            records: { conditionalFormat: { held: scaleOf(RED, BLUE) } },
        });
        const ctx = bookContext(workbook, { draftRule: draftOf('held', scale) });
        const stored = () => conditionalStyles(ctx, [A1_TO_A3])['2_0']?.bg;
        expect(fills(ctx)['2_0']).toBe(GREEN);
        expect(stored()).toBe(BLUE);
        applyOps(workbook, [{ kind: 'input', sheet: 's1', cells: [[0, 0, { v: 9 }]] }]);
        settleView(ctx, [['s1', [5, 5, 5, 5]]], false);
        expect(fills(ctx)['2_0']).toBe(GREEN);
        settleView(ctx, [['s1', [0, 0, 0, 0]]], false);
        expect(fills(ctx)['2_0']).not.toBe(GREEN);
        expect(fills(ctx)['0_0']).toBe(GREEN);
        expect(stored()).not.toBe(BLUE);
        applyOps(workbook, [{ kind: 'input', sheet: 's1', cells: [[0, 0, { v: 1 }]] }]);
        settleView(ctx, 'all', true);
        expect(fills(ctx)['2_0']).toBe(GREEN);
    });

    it('asks a formula of the worker once over two paints', () => {
        const asks: RuleAsk[] = [];
        const rule: DefaultRuleRecord = {
            ...over('', BLUE, 'a2', A1_TO_A3),
            conditionName: 'formula',
            conditionValue: ['=RC>1'],
        };
        const ctx = bookContext(book(), { rules: new RuleAnswers((ask) => asks.push(ask)) });
        ctx.draftRule = draftOf('new', rule);
        fills(ctx);
        fills(ctx);
        expect(asks).toEqual([{ id: 1, sheet: 's1', formula: '=RC>1', rect: A1_TO_A3 }]);
    });
});
