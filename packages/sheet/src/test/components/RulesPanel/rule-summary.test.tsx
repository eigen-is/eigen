// What a rule says in a list, where its stored form reads differently.

import { expect, test } from 'bun:test';
import type { DefaultRuleRecord } from '@workspace/lib/sheets/ops';
import { describeRule } from '../../../components/RulesPanel/rule-summary';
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

test.each<[DefaultRuleRecord['conditionName'], string]>([
    ['top10', 'Top 5'],
    ['top10_percent', 'Top 5%'],
    ['last10', 'Bottom 5'],
    ['last10_percent', 'Bottom 5%'],
])('a %s rule says its count', (conditionName, summary) => {
    const rule: DefaultRuleRecord = {
        type: 'default',
        ranges: [[0, 0, 9, 0]],
        order: 'a0',
        format: {},
        conditionName,
        conditionValue: ['5'],
    };
    expect(describeRule(rule, { book: reader(workbookOf({})) })).toBe(summary);
});
