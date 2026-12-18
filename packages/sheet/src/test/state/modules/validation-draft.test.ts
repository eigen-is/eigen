import { describe, expect, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import type { Rect, Scalar, ValidationRecord } from '@workspace/lib/sheets/ops';
import type { ValidationDraft } from '../../../state/modules/validation-draft';
import {
    cellOptions,
    misfits,
    newValidationDraft,
    validationDraft,
    validationRule,
    validationValueProblem,
} from '../../../state/modules/validation-draft';
import type { SheetSpec } from '../../book';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { listRule } from '../factories/validations';

const context = (spec: SheetSpec = {}) => bookContext(workbookOf({ name: 'Main', ...spec }, { name: 'Data' }));

const RANGES: Rect[] = [
    [1, 1, 5, 1],
    [0, 3, 1_048_575, 3],
];
const PLAIN = { prohibitInput: false, hintShow: false, hintValue: '' };

const stored = (rule: DataValidationRule): ValidationRecord => ({ ranges: RANGES, order: 'a3', rule });

// `count` cells down column A.
const down = (count: number, value: (row: number) => Scalar) =>
    Object.fromEntries(Array.from({ length: count }, (_, row) => [`A${row + 1}`, value(row)]));

const draftOf = (change: Partial<ValidationDraft>): ValidationDraft => ({
    ...newValidationDraft(context(), 'B2:B6'),
    ...change,
});
const ruleOf = (change: Partial<ValidationDraft>) => validationRule(context(), draftOf(change));
const refused = (message: string) => ({ field: 'value' as const, message });

describe('validationRule(validationDraft)', () => {
    const rules: DataValidationRule[] = [
        listRule('Open,Done'),
        listRule('Open,Done', true),
        listRule('Data!$A$1:$A$9'),
        listRule('A1:A9', true),
        { type: 'checkbox', type2: '', value1: 'Yes', value2: 'No' },
        { type: 'number', type2: 'between', value1: '1', value2: '9' },
        { type: 'number_integer', type2: 'moreThanThe', value1: '5', value2: '' },
        { type: 'number_decimal', type2: 'notEqualTo', value1: '0.5', value2: '' },
        { type: 'text_content', type2: 'include', value1: ' a, b ', value2: '' },
        { type: 'text_length', type2: 'lessThanOrEqualTo', value1: '12', value2: '' },
        { type: 'date', type2: 'notBetween', value1: '2026-01-01', value2: '2026-12-31' },
    ];
    test.each(rules)('gives back a $type rule over $value1, with nothing held too', (rule) => {
        const record = stored({ ...rule, prohibitInput: true, hintShow: true, hintValue: 'Pick one' });
        const draft = validationDraft(record);
        expect(validationRule(context(), draft)).toEqual({ ranges: RANGES, rule: record.rule });
        expect(validationRule(context(), draft, record)).toEqual({ ranges: RANGES, rule: record.rule });
    });

    test('writes the flags a rule leaves out as off', () => {
        const record = stored(listRule('Open,Done'));
        expect(validationRule(context(), validationDraft(record), record)).toEqual({
            ranges: RANGES,
            rule: { ...record.rule, ...PLAIN },
        });
    });

    test('a list reads as its options, and one that names cells as a range', () => {
        expect(validationDraft(stored(listRule('Open,,Done', true)))).toEqual({
            ranges: 'B2:B6, D:D',
            type: 'dropdown',
            type2: '',
            value1: '',
            value2: '',
            options: ['Open', 'Done'],
            several: true,
            ...PLAIN,
        });
        expect(validationDraft(stored(listRule('Data!A1:A9')))).toMatchObject({
            type: 'range',
            value1: 'Data!A1:A9',
            options: [],
            several: false,
        });
        expect(validationDraft(stored({ ...listRule('a,b'), type2: 'false' })).several).toBe(false);
    });
});

describe('an edit of a held rule', () => {
    const edited = (rule: DataValidationRule, change: Partial<ValidationDraft>) => {
        const record = stored(rule);
        return validationRule(context(), { ...validationDraft(record), ...change }, record);
    };

    // Values a person may no longer type: the options of a list typed with spaces, the date an import gives Excel's
    // "any date" and a list on a sheet that is gone.
    const kept: DataValidationRule[] = [
        listRule('Yes, No'),
        { type: 'date', type2: 'noEarlierThan', value1: '1899-12-31', value2: '' },
        listRule('Gone!A1:A9'),
    ];
    test.each(kept)('of its help text alone keeps $value1', (rule) => {
        expect(edited(rule, { hintShow: true, hintValue: 'Help' })).toEqual({
            ranges: RANGES,
            rule: { ...rule, prohibitInput: false, hintShow: true, hintValue: 'Help' },
        });
    });

    test('of what it checks checks it again', () => {
        expect(edited(listRule('Yes, No'), { options: ['Yes', ' No', 'Maybe'] })).toMatchObject({
            rule: { value1: 'Yes,No,Maybe' },
        });
        expect(edited(kept[1], { type2: 'laterThan' })).toEqual(refused('The value entered is not a date type'));
    });
});

describe('a drop-down', () => {
    test('trims its options and drops the empty ones and the repeats', () => {
        expect(ruleOf({ options: [' Open ', '', 'Done', 'Open', '  '], several: true })).toEqual({
            ranges: [[1, 1, 5, 1]],
            rule: { ...listRule('Open,Done', true), ...PLAIN },
        });
    });

    const refusals: [string, string[], string][] = [
        ['no options', [], 'Add at least one option'],
        ['only empty options', ['', ' '], 'Add at least one option'],
        ['an option with a comma', ['a', 'b,c'], "An option can't contain a comma"],
        ['one option that is a cell', ['A1'], "An option can't be a cell, such as A1"],
        ['one option that is a range', ['Data!A1:B2'], "An option can't be a cell, such as A1"],
    ];
    test.each(refusals)('refuses %s', (_what, options, message) => {
        expect(ruleOf({ options })).toEqual(refused(message));
    });

    test('takes an option that reads as a cell beside another', () => {
        expect(ruleOf({ options: ['A1', 'B2'] })).toMatchObject({ rule: { value1: 'A1,B2' } });
    });

    test('from a range keeps the range as typed, and refuses one that names no cells', () => {
        const rule = { ...listRule('Data!A1:A9'), ...PLAIN };
        expect(ruleOf({ type: 'range', value1: ' Data!A1:A9 ' })).toEqual({ ranges: [[1, 1, 5, 1]], rule });
        for (const value1 of ['', 'foo', 'Gone!A1', 'A1,B1'])
            expect(ruleOf({ type: 'range', value1 })).toEqual(refused('Enter a cell range, such as A1:B10'));
    });
});

// The dialog checks its draft with validationValueProblem, and the editor gets the same words through validationRule.
describe('a refusal', () => {
    test('of the ranges comes first', () => {
        expect(ruleOf({ ranges: 'foo', options: [] })).toEqual({
            field: 'ranges',
            message: 'Enter a cell range, such as A1:B10',
        });
    });

    const NUMBER = 'The value entered is not a numeric type';
    const LENGTH = 'Text length must be an integer greater than or equal to 0';
    const DATE = 'The value entered is not a date type';
    const ORDER = 'The value 2 cannot be less than the value 1';
    const refusals: [type: string, type2: string, value1: string, value2: string, message: string][] = [
        ['checkbox', '', '', '', 'Checkbox content cannot be empty'],
        ['checkbox', '', 'Yes', '', 'Checkbox content cannot be empty'],
        ['number', 'equal', 'abc', '', NUMBER],
        ['number_integer', 'between', '1', '', NUMBER],
        ['number_decimal', 'between', '5', '1', ORDER],
        ['text_content', 'include', '', '', 'The text content cannot be empty'],
        ['text_length', 'equal', '', '', NUMBER],
        ['text_length', 'equal', '1.5', '', LENGTH],
        ['text_length', 'between', '1', '', NUMBER],
        ['text_length', 'between', '1', '2.5', LENGTH],
        ['text_length', 'notBetween', '5', '1', ORDER],
        ['date', 'equal', 'soon', '', DATE],
        ['date', 'between', '2026-01-01', '', DATE],
        ['date', 'between', '2026-01-02', '2026-01-01', 'Date 2 cannot be less than date 1'],
    ];
    test.each(refusals)('of %s %s "%s" "%s"', (type, type2, value1, value2, message) => {
        expect(ruleOf({ type, type2, value1, value2 })).toEqual(refused(message));
    });

    test('of a list with no options keeps the words of the dialog there', () => {
        expect(validationValueProblem(listRule(''))).toBe('The drop-down list option cannot be empty');
        expect(validationValueProblem(listRule('Red,Green'))).toBeUndefined();
    });
});

describe('the options of a new rule', () => {
    test('are the distinct texts its cells show, row by row, without one that holds a comma', () => {
        const ctx = context({
            cells: { B1: 'Open', C1: 0.5, B2: 'a,b', C2: 'Done', B3: 'Open', C3: ' ', B4: 'Last', F1: 'Elsewhere' },
            looks: [['C1', { fa: '0%' }]],
        });
        expect(newValidationDraft(ctx, 'B1:C4, E1')).toEqual({
            ranges: 'B1:C4, E1',
            type: 'dropdown',
            type2: '',
            value1: '',
            value2: '',
            options: ['Open', '50%', 'Done', 'Last'],
            several: false,
            ...PLAIN,
        });
        expect(newValidationDraft(ctx, 'foo').options).toEqual([]);
    });

    test('stop at 50', () => {
        const ctx = context({ cells: down(60, (row) => `v${row}`) });
        const options = cellOptions(ctx, [[0, 0, 1_048_575, 0]]);
        expect([options.length, options[0], options[49]]).toEqual([50, 'v0', 'v49']);
    });
});

describe('misfits', () => {
    const list = listRule('Open,Done');

    test('are the cells with a value the rule refuses, over every range', () => {
        const ctx = context({ cells: { A1: 'Open', A2: 'Nope', A3: '', A5: 7, C1: 'Done', C2: 'x', D1: 'x' } });
        const ranges: Rect[] = [
            [0, 0, 9, 0],
            [0, 2, 9, 2],
        ];
        expect(misfits(ctx, ranges, list)).toEqual({
            cells: [
                { r: 1, c: 0 },
                { r: 4, c: 0 },
                { r: 1, c: 2 },
            ],
            more: false,
        });
    });

    test('are none over an empty column', () => {
        expect(misfits(context({ cells: { A1: 'x' } }), [[0, 1, 1_048_575, 1]], list)).toEqual({
            cells: [],
            more: false,
        });
    });

    test('stop at 1,000, and say whether there are more', () => {
        for (const [count, more] of [
            [1000, false],
            [1001, true],
        ] as const) {
            const found = misfits(context({ cells: down(count, () => 'x') }), [[0, 0, 1_048_575, 0]], list);
            expect([found.cells.length, found.more]).toEqual([1000, more]);
        }
    });

    test('stop after 100,000 cells read, and say the rest is unread', () => {
        const cells = (count: number) => ({
            records: {},
            cells: down(count, () => 'Open'),
        });
        expect(misfits(context(cells(100_000)), [[0, 0, 1_048_575, 0]], list)).toEqual({ cells: [], more: false });
        expect(misfits(context(cells(100_001)), [[0, 0, 1_048_575, 0]], list)).toEqual({ cells: [], more: true });
    });
});
