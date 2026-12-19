import { describe, expect, test } from 'bun:test';
import { dateSerial } from '@workspace/formula/text';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { MAX_SHORT_TEXT } from '@workspace/lib/sheets/limits';
import type { Rect, Scalar, ValidationRecord } from '@workspace/lib/sheets/ops';
import type { ValidationDraft } from '../../../state/modules/validation-draft';
import {
    cellOptions,
    misfits,
    newValidationDraft,
    validationDraft,
    validationRule,
} from '../../../state/modules/validation-draft';
import type { SheetSpec } from '../../book';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { listRule, sourceRule, tickBox } from '../factories/validations';

const context = (spec: SheetSpec = {}) => bookContext(workbookOf({ name: 'Main', ...spec }, { name: 'Data' }));

const RANGES: Rect[] = [
    [1, 1, 5, 1],
    [0, 3, 1_048_575, 3],
];
const PLAIN = { prohibitInput: false, hintShow: false, hintValue: '' };
const COLUMN: Rect = [0, 0, 1_048_575, 0];

const stored = (rule: DataValidationRule): ValidationRecord => ({ ranges: RANGES, order: 'a3', rule });

// `count` cells down column A.
const down = (count: number, value: (row: number) => Scalar) =>
    Object.fromEntries(Array.from({ length: count }, (_, row) => [`A${row + 1}`, value(row)]));

const draftOf = (change: Partial<ValidationDraft>): ValidationDraft => ({
    ...newValidationDraft(context(), 'B2:B6'),
    ...change,
});
const ruleOf = (change: Partial<ValidationDraft>) => validationRule(context(), draftOf(change));
const texts = (...options: string[]) => options.map((text) => ({ text }));
const refused = (message: string, field: 'value1' | 'value2' = 'value1') => ({ field, message });

describe('validationRule(validationDraft)', () => {
    const rules: DataValidationRule[] = [
        listRule(['Open', 'Done']),
        listRule(['Open', 'Done'], true),
        listRule(['Red, dark', 'Blue']),
        listRule([{ text: 'Open', color: '#2b7fff' }, 'Waiting', { text: 'Done', color: '#00c950' }]),
        sourceRule('s2', [0, 0, 8, 0]),
        sourceRule('s1', COLUMN, true),
        tickBox('Yes', 'No'),
        { type: 'number', condition: 'between', values: [1, 9] },
        { type: 'number', kind: 'whole', condition: 'greaterThan', values: [5] },
        { type: 'number', condition: 'notEqual', values: [0.5] },
        { type: 'text', match: 'contains', text: ' a, b ' },
        { type: 'length', condition: 'lessThanOrEqual', values: [12] },
        { type: 'date', condition: 'notBetween', values: [dateSerial(2026, 1, 1), dateSerial(2026, 12, 31)] },
    ];
    test.each(rules)('gives back a $type rule, with nothing held too', (rule) => {
        const record = stored({ ...rule, help: 'Pick one', reject: 1 });
        const draft = validationDraft(context(), record);
        expect(validationRule(context(), draft)).toEqual({ ranges: RANGES, rule: record.rule });
        expect(validationRule(context(), draft, record)).toEqual({ ranges: RANGES, rule: record.rule });
    });

    test('writes no help or reject a rule leaves out', () => {
        const record = stored(listRule(['Open', 'Done']));
        expect(validationRule(context(), validationDraft(context(), record), record)).toEqual({
            ranges: RANGES,
            rule: record.rule,
        });
    });

    test('shows empty help as help with no text, the built-in prompt', () => {
        const record = stored({ ...listRule(['Open']), help: '' });
        expect(validationDraft(context(), record)).toMatchObject({ hintShow: true, hintValue: '' });
        expect(validationRule(context(), validationDraft(context(), record))).toMatchObject({ rule: { help: '' } });
    });

    test('a list reads as its options, and a source as the cells it names', () => {
        expect(validationDraft(context(), stored(listRule(['Open', 'Done'], true)))).toEqual({
            ranges: 'B2:B6, D:D',
            type: 'list',
            type2: '',
            value1: '',
            value2: '',
            options: [{ text: 'Open' }, { text: 'Done' }],
            several: true,
            ...PLAIN,
        });
        const source = (rule: DataValidationRule) => validationDraft(context(), stored(rule));
        expect(source(sourceRule('s2', [0, 0, 8, 0]))).toMatchObject({
            type: 'range',
            value1: 'Data!A1:A9',
            options: [],
            several: false,
        });
        expect(source(sourceRule('s1', COLUMN)).value1).toBe('Main!A:A');
        expect(source(sourceRule('s1', null)).value1).toBe('#REF!');
        expect(source(sourceRule('gone', [0, 0, 8, 0])).value1).toBe('#REF!');
    });

    test('a date reads as its day', () => {
        const rule: DataValidationRule = { type: 'date', condition: 'greaterThanOrEqual', values: [1] };
        expect(validationDraft(context(), stored(rule))).toMatchObject({
            type2: 'greaterThanOrEqual',
            value1: '1899-12-31',
        });
    });

    test('a whole number is its own type', () => {
        const kind = (rule: DataValidationRule) => validationDraft(context(), stored(rule)).type;
        expect(kind({ type: 'number', condition: 'equal', values: [1] })).toBe('number');
        expect(kind({ type: 'number', kind: 'whole', condition: 'equal', values: [1] })).toBe('whole');
    });
});

describe('an edit of a held rule', () => {
    const edited = (rule: DataValidationRule, change: Partial<ValidationDraft>) => {
        const record = stored(rule);
        return validationRule(context(), { ...validationDraft(context(), record), ...change }, record);
    };

    // Values a person may no longer type: options with spaces around them, as an import keeps them, and a list whose
    // cells are gone.
    const kept: DataValidationRule[] = [
        listRule(['Yes', ' No']),
        sourceRule('s2', null),
        sourceRule('gone', [0, 0, 8, 0]),
    ];
    test.each(kept)('of its help text alone keeps the rest as stored', (rule) => {
        expect(edited(rule, { hintShow: true, hintValue: 'Help' })).toEqual({
            ranges: RANGES,
            rule: { ...rule, help: 'Help' },
        });
    });

    test('of what it checks checks it again', () => {
        expect(edited(listRule(['Yes', ' No']), { options: texts('Yes', ' No', 'Maybe') })).toMatchObject({
            rule: listRule(['Yes', 'No', 'Maybe']),
        });
        expect(edited(sourceRule('s2', null), { several: true })).toEqual(
            refused('Enter a cell range, such as A1:B10'),
        );
    });
});

describe('a drop-down', () => {
    test('trims its options and drops the empty ones and the repeats, a repeat with its color', () => {
        const options = [
            { text: ' Open ', color: '#fb2c36' },
            { text: '' },
            { text: 'Done' },
            { text: 'Open', color: '#2b7fff' },
            { text: '  ' },
        ];
        expect(ruleOf({ options, several: true })).toEqual({
            ranges: [[1, 1, 5, 1]],
            rule: listRule([{ text: 'Open', color: '#fb2c36' }, 'Done'], true),
        });
    });

    test.each([[[]], [texts('', ' ')]])('refuses %p, which holds no option', (options) => {
        expect(ruleOf({ options })).toEqual(refused('Add at least one option'));
    });

    test('takes a comma in an option of a single pick, and refuses one where several may be picked', () => {
        expect(ruleOf({ options: texts('a', 'b,c') })).toMatchObject({ rule: listRule(['a', 'b,c']) });
        expect(ruleOf({ options: texts('a', 'b,c'), several: true })).toEqual(
            refused("An option can't contain a comma"),
        );
    });

    test('takes an option that reads as a cell, as options are never a source', () => {
        expect(ruleOf({ options: texts('A1') })).toMatchObject({ rule: listRule(['A1']) });
    });

    test('stores the color an edit gives an option, and none for an option whose color is taken off', () => {
        const record = stored(listRule([{ text: 'Open', color: '#2b7fff' }, 'Done']));
        const draft = validationDraft(context(), record);
        const options = [{ text: 'Open' }, { text: 'Done', color: '#00c950' }];
        expect(validationRule(context(), { ...draft, options }, record)).toEqual({
            ranges: RANGES,
            rule: listRule(['Open', { text: 'Done', color: '#00c950' }]),
        });
    });

    test('from a range names its cells by sheet, the rule sheet when typed bare', () => {
        expect(ruleOf({ type: 'range', value1: ' Data!A1:A9 ' })).toEqual({
            ranges: [[1, 1, 5, 1]],
            rule: sourceRule('s2', [0, 0, 8, 0]),
        });
        expect(ruleOf({ type: 'range', value1: "'Main'!$A$1:$A$9" })).toMatchObject({
            rule: sourceRule('s1', [0, 0, 8, 0]),
        });
        expect(ruleOf({ type: 'range', value1: 'Data!A:A' })).toMatchObject({ rule: sourceRule('s2', COLUMN) });
        const onData = { ...context(), currentSheetId: 's2' };
        expect(validationRule(onData, draftOf({ type: 'range', value1: 'A1:A9' }))).toMatchObject({
            rule: sourceRule('s2', [0, 0, 8, 0]),
        });
        for (const value1 of ['', 'foo', 'Gone!A1', 'A1,B1', '#REF!', '=A1'])
            expect(ruleOf({ type: 'range', value1 })).toEqual(refused('Enter a cell range, such as A1:B10'));
    });
});

describe('a refusal', () => {
    test('of the ranges comes first', () => {
        expect(ruleOf({ ranges: 'foo', options: [] })).toEqual({
            field: 'ranges',
            message: 'Enter a cell range, such as A1:B10',
        });
    });

    const BOTH = 'Enter both values';
    const NUMBER = 'Enter a number';
    const LENGTH = 'Enter a whole number, 0 or more';
    const DATE = 'Select a date';
    const ORDER = 'The second value must be at least the first';
    type Refusal = [
        type: string,
        type2: string,
        value1: string,
        value2: string,
        field: 'value1' | 'value2',
        message: string,
    ];
    const refusals: Refusal[] = [
        ['tickBox', '', '', '', 'value1', BOTH],
        ['tickBox', '', 'Yes', '', 'value2', BOTH],
        ['number', 'equal', 'abc', '', 'value1', NUMBER],
        ['number', 'equal', '5abc', '', 'value1', NUMBER],
        ['whole', 'between', '1', '', 'value2', NUMBER],
        ['number', 'between', '5', '1', 'value2', ORDER],
        ['text', 'contains', '', '', 'value1', 'Enter some text'],
        ['length', 'equal', '', '', 'value1', LENGTH],
        ['length', 'equal', '1.5', '', 'value1', LENGTH],
        ['length', 'between', '1', '', 'value2', LENGTH],
        ['length', 'between', '1', '2.5', 'value2', LENGTH],
        ['length', 'notBetween', '5', '1', 'value2', ORDER],
        ['date', 'equal', 'soon', '', 'value1', DATE],
        ['date', 'equal', '2026-02-30', '', 'value1', DATE],
        ['date', 'equal', '1899-12-29', '', 'value1', DATE],
        ['date', 'between', '2026-01-01', '', 'value2', DATE],
        ['date', 'between', '2026-01-02', '2026-01-01', 'value2', 'The second date must not be before the first'],
    ];
    test.each(refusals)('of %s %s "%s" "%s"', (type, type2, value1, value2, field, message) => {
        expect(ruleOf({ type, type2, value1, value2 })).toEqual(refused(message, field));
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
            type: 'list',
            type2: '',
            value1: '',
            value2: '',
            options: texts('Open', '50%', 'Done', 'Last'),
            several: false,
            ...PLAIN,
        });
        expect(newValidationDraft(ctx, 'foo').options).toEqual([]);
    });

    test('leave out a text longer than an option may be', () => {
        const ctx = context({ cells: { A1: 'Open', A2: 'x'.repeat(MAX_SHORT_TEXT + 1), A3: 'Done' } });
        expect(cellOptions(ctx, [COLUMN])).toEqual(texts('Open', 'Done'));
    });

    test('stop at 50', () => {
        const ctx = context({ cells: down(60, (row) => `v${row}`) });
        const options = cellOptions(ctx, [COLUMN]);
        expect([options.length, options[0].text, options[49].text]).toEqual([50, 'v0', 'v49']);
    });
});

describe('misfits', () => {
    const list = listRule(['Open', 'Done']);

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
            const found = misfits(context({ cells: down(count, () => 'x') }), [COLUMN], list);
            expect([found.cells.length, found.more]).toEqual([1000, more]);
        }
    });

    test('stop after 100,000 cells read, and say the rest is unread', () => {
        const cells = (count: number) => ({
            records: {},
            cells: down(count, () => 'Open'),
        });
        expect(misfits(context(cells(100_000)), [COLUMN], list)).toEqual({ cells: [], more: false });
        expect(misfits(context(cells(100_001)), [COLUMN], list)).toEqual({ cells: [], more: true });
    });
});
