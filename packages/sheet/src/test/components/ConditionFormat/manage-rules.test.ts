// The Manage rules dialog lists the sheet's conditional formats, each with its description and range, and a named
// delete button that asks first, then removes that rule. It is a list with no submit, so its footer has only Close.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { bookOf } from '../../state/factories/old-book';
import { formatList, formatsOf } from '../../state/factories/validations';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { ManageRules } = await import('../../../components/ConditionFormat/ManageRules');

type Rule = ReturnType<typeof formatList>[number];
type SheetConfig = import('../../../state').SheetConfig;

const GREATER_THAN: Rule = {
    type: 'default',
    ranges: [{ row: [0, 3], column: [0, 0] }],
    format: { textColor: null, cellColor: '#d0fae5' },
    conditionName: 'greaterThan',
    conditionRange: [],
    conditionValue: ['3'],
};
const COLOR_SCALE: Rule = {
    type: 'colorGradation',
    ranges: [{ row: [1, 1], column: [1, 1] }],
    format: ['#f8696b', '#ffffff'],
};

// The rules are the old sheet's, and the book holds them as the bridge scopes them, `id_1/f1`.
const openManageRules = (rules: Rule[], config: SheetConfig = {}) => {
    const sheets = [
        { name: 'sheet', id: 'id_1', order: 0, config, data: [[null]], conditionalFormats: formatsOf(rules) },
    ];
    return renderSheetDialog((d) => d.showDialog(createElement(ManageRules)), { sheets, book: bookOf(sheets) });
};

const deleteButtons = () => [
    ...document.querySelectorAll<HTMLElement>('[role="dialog"] button[aria-label="Delete rule"]'),
];

test('it lists the rules in one dialog with only Close, which closes it', async () => {
    const dialog = await openManageRules([GREATER_THAN, COLOR_SCALE]);
    expect(dialog.dialogs()).toHaveLength(1);
    expect(dialog.title()).toBe('Manage rules');
    expect(dialog.footer()).toEqual(['Close']);
    expect(dialog.button('Close')?.dataset.size).toBe('default');
    expect(document.querySelector('[data-slot="dialog-close"]')).not.toBeNull();
    // A long list scrolls inside the dialog, so the footer stays on screen.
    expect(document.querySelector('[role="dialog"] .overflow-y-auto')?.classList).toContain('max-h-[40vh]');
    await dialog.click('Close');
    expect(dialog.dialogs()).toHaveLength(0);
    expect(formatList(dialog.context().sheets[0]?.conditionalFormats)).toEqual([GREATER_THAN, COLOR_SCALE]);
});

test('a sheet with no rules says so', async () => {
    const dialog = await openManageRules([]);
    expect(dialog.dialogs()[0]?.textContent).toContain('No rules on this sheet.');
});

test('each rule has a named delete button that asks, and Delete removes that rule', async () => {
    const dialog = await openManageRules([GREATER_THAN, COLOR_SCALE]);
    expect(dialog.dialogs()[0]?.textContent).toContain('Greater than 3');
    expect(dialog.dialogs()[0]?.textContent).toContain('A1:A4');
    expect(dialog.dialogs()[0]?.textContent).toContain('B2');
    expect(deleteButtons()).toHaveLength(2);
    await act(async () => deleteButtons()[0]?.click());
    const question = dialog.dialogs().at(-1);
    expect(question?.querySelector('h2')?.textContent).toBe('Delete rule?');
    expect(question?.textContent).toContain('Delete Greater than 3 on A1:A4?');
    expect(formatList(dialog.context().sheets[0]?.conditionalFormats)).toEqual([GREATER_THAN, COLOR_SCALE]);
    await dialog.click('Delete');
    expect(formatList(dialog.context().sheets[0]?.conditionalFormats)).toEqual([COLOR_SCALE]);
    expect(dialog.dialogs()).toHaveLength(1);
    expect(deleteButtons()).toHaveLength(1);
    expect(dialog.dialogs()[0]?.textContent).not.toContain('Greater than 3');
    expect(dialog.title()).toBe('Manage rules');
});

test('Cancel on the question keeps the rule', async () => {
    const dialog = await openManageRules([GREATER_THAN]);
    await act(async () => deleteButtons()[0]?.click());
    await dialog.click('Cancel');
    expect(formatList(dialog.context().sheets[0]?.conditionalFormats)).toEqual([GREATER_THAN]);
    expect(dialog.dialogs()).toHaveLength(1);
});

test('a formula rule, such as one whose value reads a cell, shows its key as typed at its first cell', async () => {
    const ranges: Rule['ranges'] = [{ row: [2, 3], column: [0, 0] }];
    const dialog = await openManageRules([
        { ...GREATER_THAN, ranges, conditionName: 'formula', conditionValue: ['=RC>R1C2'] },
    ]);
    expect(dialog.dialogs()[0]?.textContent).toContain('Custom formula =A3>$B$1');
});

test('it opens with the focus on the dialog, not on a delete button that Enter would press', async () => {
    await openManageRules([GREATER_THAN, COLOR_SCALE]);
    expect(document.activeElement?.getAttribute('role')).toBe('dialog');
});
