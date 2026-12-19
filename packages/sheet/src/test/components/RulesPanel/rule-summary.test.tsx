// What a rule says in a list, where its stored form reads differently.

import { expect, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import type { DefaultRuleRecord } from '@workspace/lib/sheets/ops';
import { describeRule, describeValidation, scaleGradient } from '../../../components/RulesPanel/rule-summary';
import { reader, workbookOf } from '../../book';
import { listRule, sourceRule, tickBox } from '../../state/factories/validations';

const book = reader(workbookOf({ name: 'Main' }, { id: 'q', name: "Q1 'plan'" }));

test('a formula rule, such as one whose value reads a cell, shows its key as typed at its first cell', () => {
    const rule: DefaultRuleRecord = {
        type: 'default',
        ranges: [[2, 0, 3, 0]],
        order: 'a0',
        look: {},
        conditionName: 'formula',
        conditionValue: ['=RC>R1C2'],
    };
    expect(describeRule(rule, { book })).toBe('Formula =A3>$B$1');
});

test.each<[DefaultRuleRecord['conditionName'], string, string]>([
    ['top10', '5', 'Top 5'],
    ['top10_percent', '5', 'Top 5%'],
    ['last10', '5', 'Bottom 5'],
    ['last10_percent', '5', 'Bottom 5%'],
    ['occurrenceDate', '2026-01-01', 'Date is 1 Jan 2026'],
    ['occurrenceDate', '2026-02-30', 'Date is 2026-02-30'],
    ['occurrenceDate', 'soon', 'Date is soon'],
])('a %s rule on %s reads as a person says it', (conditionName, value, summary) => {
    const rule: DefaultRuleRecord = {
        type: 'default',
        ranges: [[0, 0, 9, 0]],
        order: 'a0',
        look: {},
        conditionName,
        conditionValue: [value],
    };
    expect(describeRule(rule, { book })).toBe(summary);
});

test.each<[DataValidationRule, string]>([
    [listRule(['Open', 'Done, late']), 'Drop-down: Open, Done, late'],
    [sourceRule('q', [0, 0, 2, 0]), "Drop-down from 'Q1 ''plan'''!A1:A3"],
    [sourceRule('s1', null), 'Drop-down from #REF!'],
    [tickBox('Yes', 'No'), 'Tick box'],
    [{ type: 'number', condition: 'between', values: [1, 10] }, 'Number between 1 and 10'],
    [{ type: 'number', kind: 'whole', condition: 'greaterThan', values: [3] }, 'Whole number greater than 3'],
    [{ type: 'number', kind: 'decimal', condition: 'notEqual', values: [0.5] }, 'Decimal number not equal to 0.5'],
    [{ type: 'text', match: 'contains', text: 'ACME' }, 'Text contains ACME'],
    [{ type: 'text', match: 'exactly', text: 'ACME' }, 'Text is exactly ACME'],
    [{ type: 'length', condition: 'equal', values: [5] }, 'Text length equal to 5'],
    [{ type: 'date', condition: 'between', values: [46023, 46387] }, 'Date between 1 Jan 2026 and 31 Dec 2026'],
    [{ type: 'date', condition: 'lessThan', values: [45322] }, 'Date earlier than 31 Jan 2024'],
    [{ type: 'date', condition: 'greaterThanOrEqual', values: [45322] }, 'Date not earlier than 31 Jan 2024'],
])('the validation rule %o reads as a person says it', (rule, summary) => {
    expect(describeValidation(rule, { book })).toBe(summary);
});

test("a scale's swatch runs from the lowest value's color, which is stored first", () => {
    expect(scaleGradient(['#fff', '#0f0'])).toBe('linear-gradient(to right, #fff, #0f0)');
});
