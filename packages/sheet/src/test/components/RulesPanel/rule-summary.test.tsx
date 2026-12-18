// What a rule says in a list, where its stored form reads differently.

import { expect, test } from 'bun:test';
import type { DefaultRuleRecord } from '@workspace/lib/sheets/ops';
import { describeRule, describeValidation } from '../../../components/RulesPanel/rule-summary';
import { reader, workbookOf } from '../../book';

test('a formula rule, such as one whose value reads a cell, shows its key as typed at its first cell', () => {
    const rule: DefaultRuleRecord = {
        type: 'default',
        ranges: [[2, 0, 3, 0]],
        order: 'a0',
        format: {},
        conditionName: 'formula',
        conditionValue: ['=RC>R1C2'],
    };
    expect(describeRule(rule, { book: reader(workbookOf({})) })).toBe('Formula =A3>$B$1');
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
        format: {},
        conditionName,
        conditionValue: [value],
    };
    expect(describeRule(rule, { book: reader(workbookOf({})) })).toBe(summary);
});

test.each([
    ['text_content', 'include', 'ACME', '', 'Text contains ACME'],
    ['text_content', 'equal', 'ACME', '', 'Text is exactly ACME'],
    ['text_length', 'equal', '5', '', 'Text length equal to 5'],
    ['date', 'between', '2026-01-01', '2026-12-31', 'Date between 1 Jan 2026 and 31 Dec 2026'],
    ['date', 'earlierThan', '2026-02-30', '', 'Date earlier than 2026-02-30'],
    ['date', 'laterThan', 'soon', '', 'Date later than soon'],
])('a %s rule with the condition %s on %s reads as a person says it', (type, type2, value1, value2, summary) => {
    expect(describeValidation({ type, type2, value1, value2 })).toBe(summary);
});
