import { describe, expect, it } from 'bun:test';
import { sheetFinder, storedText } from '@workspace/formula/text';
import type { SingleRange } from '@workspace/lib/sheets';
import type { ConditionRuleType } from '../../../state/modules/condition-format';
import { conditionalStyles, conditionRuleError } from '../../../state/modules/condition-format';
import type { ConditionRulesProps } from '../../../state/types';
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
                format: { cellColor: '#ff0000' },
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
            format: { cellColor: '#ff0000' },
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

// A rule the dialog checks, with a value typed for its type.
function ruleDraft(rulesType: ConditionRuleType, typed: Partial<ConditionRulesProps> = {}): ConditionRulesProps {
    return {
        rulesType,
        rulesValue: '',
        textColor: { check: false, color: '#009966' },
        cellColor: { check: true, color: '#d0fae5' },
        betweenValue: { value1: '', value2: '' },
        dateValue: '',
        repeatValue: '0',
        projectValue: '10',
        ...typed,
    };
}

// A1 holds 5 and B1 holds 7; B2:C3 is selected.
function ctxForRule(): SheetsContext {
    const ctx = workbookContextFactory({
        selections: [{ row: [1, 2], column: [1, 2] }],
    });
    ctx.sheets[1].name = 'Sheet2';
    ctx.sheets[0].data = numberRows([
        [5, 7, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
    ]);
    return ctx;
}

// What conditionRuleError says about a rule. It leaves no notice behind.
function refusal(draft: ConditionRulesProps): string | undefined {
    const ctx = ctxForRule();
    const error = conditionRuleError(ctx, draft);
    expect(ctx.warning).toBeUndefined();
    return error;
}

const NUMBER_OR_CELL = 'Enter a number, or a cell such as =A1';

describe('state/condition-format — conditionRuleError', () => {
    it('refuses a range, a list of cells or no cell after =', () => {
        for (const rulesValue of ['=A1:B1', '=A1,B1', '=abc', '=', '=Nowhere!A1']) {
            expect(refusal(ruleDraft('greaterThan', { rulesValue }))).toBe('Enter a single cell, such as =A1');
        }
    });

    it('refuses a Between rule whose second value is empty', () => {
        expect(refusal(ruleDraft('between', { betweenValue: { value1: '1', value2: '' } }))).toBe(NUMBER_OR_CELL);
    });

    it('refuses text where a number rule needs a number', () => {
        const typed: [ConditionRuleType, Partial<ConditionRulesProps>][] = [
            ['greaterThan', { rulesValue: 'abc' }],
            ['lessThan', { rulesValue: ' ' }],
            ['between', { betweenValue: { value1: 'abc', value2: '3' } }],
            ['between', { betweenValue: { value1: '1', value2: 'abc' } }],
        ];
        for (const [rulesType, draft] of typed) {
            expect(refusal(ruleDraft(rulesType, draft))).toBe(NUMBER_OR_CELL);
        }
    });

    it('refuses a missing date and a count outside 1 to 1000', () => {
        expect(refusal(ruleDraft('occurrenceDate'))).toBe('Select a date');
        expect(refusal(ruleDraft('occurrenceDate', { dateValue: '2026-11-02' }))).toBeUndefined();
        for (const projectValue of ['0', '1001', '2.5', '']) {
            expect(refusal(ruleDraft('top10', { projectValue }))).toBe('Enter a whole number from 1 to 1000');
        }
        expect(refusal(ruleDraft('last10_percent', { projectValue: '1000' }))).toBeUndefined();
    });

    it('takes a rule with no value as it is', () => {
        expect(refusal(ruleDraft('aboveAverage'))).toBeUndefined();
        expect(refusal(ruleDraft('duplicateValue', { repeatValue: '1' }))).toBeUndefined();
    });
});
