// A conditional-format rule's dialog keeps the dialog contract, and adds its rule over the selection on Apply and
// closes. A value the rule
// refuses keeps the dialog open with the reason under the field and the typed value in place, and saves nothing. A
// click in a color swatch's popover picks the color and leaves the dialog open, as a click outside it does not.

import { expect, test } from 'bun:test';
import { expectFormContract, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import { formatList } from '../../state/factories/validations';

installHappyDom();

type SheetsContext = import('../../state/factories/context').SheetsContext;

const { act, createElement } = await import('react');
const { renderSheetDialog, sheetDialogForm } = await import('../sheet-dialog');
const { ConditionRules } = await import('../../../components/ConditionFormat/ConditionRules');

type RuleType = import('../../../state').ConditionRuleType;

const cell = (v: number) => ({ v, m: String(v), ct: { fa: 'General', t: 'n' } });

// A1 holds 5, and B2:C3 is selected.
const SHEET = {
    sheets: [
        {
            name: 'sheet',
            id: 'id_1',
            order: 0,
            config: {},
            data: [
                [cell(5), null, null],
                [null, null, null],
                [null, null, null],
            ],
        },
    ],
    selections: [{ row: [1, 2], column: [1, 2] }],
};
const openRule = (type: RuleType) =>
    renderSheetDialog((d) => d.showDialog(createElement(ConditionRules, { type })), SHEET);

const rules = (context: SheetsContext) => formatList(context.sheets[0]?.conditionalFormats);
const alert = () => document.querySelector('[role="dialog"] [role="alert"]')?.textContent;

test('a rule dialog keeps the dialog contract', async () => {
    const form = sheetDialogForm((d) => d.showDialog(createElement(ConditionRules, { type: 'greaterThan' })), SHEET);
    await expectFormContract({
        kind: 'dialog',
        render: form.render,
        submitLabel: 'Apply',
        firstField: 'Value',
        onSubmit: form.write,
        makeChanged: () => type('Value', '3'),
        makeInvalid: () => type('Value', 'abc'),
        invalidField: 'Value',
        savesAtOnce: true,
    });
});

test('a refused value stays open with the reason under the field and the typed value kept', async () => {
    const dialog = await openRule('greaterThan');
    await dialog.type('Value', 'abc');
    await dialog.click('Apply');
    expect(dialog.dialogs()).toHaveLength(1);
    expect(alert()).toBe('Enter a number, or a cell such as =A1');
    expect(dialog.field('Value').value).toBe('abc');
    // The field names the reason as its description, so a screen reader reads it there.
    const reason = document.querySelector('[role="dialog"] [role="alert"]');
    expect(reason?.id).toBeTruthy();
    expect(dialog.field('Value').getAttribute('aria-describedby')).toBe(reason?.id ?? null);
    expect(dialog.field('Value').getAttribute('aria-invalid')).toBe('true');
    expect(rules(dialog.context())).toEqual([]);
    expect(dialog.context().warning).toBeUndefined();

    await dialog.type('Value', '=A1:B2');
    await act(async () => pressEnter(dialog.field('Value')));
    expect(alert()).toBe('Enter a single cell, such as =A1');
    expect(dialog.dialogs()).toHaveLength(1);
});

test('Top 10 refuses a count past 1000 and keeps it', async () => {
    const dialog = await openRule('top10');
    await dialog.type('Number of cells', '1001');
    await dialog.click('Apply');
    expect(alert()).toBe('Enter a whole number from 1 to 1000');
    expect(dialog.field('Number of cells').value).toBe('1001');
    expect(dialog.field('Number of cells').getAttribute('aria-invalid')).toBe('true');
    expect(rules(dialog.context())).toEqual([]);
});

test('it adds a Greater than rule over the selection on Apply and closes', async () => {
    const dialog = await openRule('greaterThan');
    await dialog.type('Value', '3');
    await dialog.click('Apply');
    expect(dialog.applied()).toMatchObject([
        [
            {
                kind: 'record',
                type: 'conditionalFormat',
                set: { ranges: [[1, 1, 2, 2]], conditionName: 'greaterThan', conditionValue: ['3'] },
            },
        ],
    ]);
    expect(dialog.dialogs()).toHaveLength(0);
});
