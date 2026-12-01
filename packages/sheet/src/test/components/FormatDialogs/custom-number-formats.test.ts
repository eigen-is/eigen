// The Custom number formats dialog keeps the dialog contract. It opens on the format of the focus cell and previews the
// pattern on its value, and Apply sets the pattern on the selection and closes. A pattern numfmt can't read says why
// under the field and keeps what was typed, and an empty one says so on Apply. A preset fills the pattern field, from
// the mouse or the keyboard.

import { expect, test } from 'bun:test';
import type { Op } from '@workspace/lib/sheets/ops';
import { expectFormContract, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import type { SheetsContext } from '../../state/factories/context';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog, sheetDialogForm } = await import('../sheet-dialog');
const { CustomNumberFormats } = await import('../../../components/FormatDialogs/CustomNumberFormats');

const PATTERN = 'Number format';

// A1:B1 selected, A1 holding 1234.5 in the two-decimal format.
const A1_FORMATTED = {
    sheets: [
        {
            name: 'sheet',
            id: 'id_1',
            order: 0,
            config: {},
            data: [
                [
                    { v: 1234.5, m: '1,234.50', ct: { fa: '#,##0.00', t: 'n' } },
                    { v: 2, m: '2' },
                ],
            ],
        },
    ],
    selections: [{ row: [0, 0], column: [0, 1], row_focus: 0, column_focus: 0 }],
    editingCellPosition: [],
};
const openNumberFormats = () =>
    renderSheetDialog((d) => d.showDialog(createElement(CustomNumberFormats)), A1_FORMATTED);

// A preset row by its first text. A browser clicks a focused button on Enter or Space, and type="button" keeps that
// click from submitting the form, so a row that is such a button can be picked from the keyboard.
const presetRow = (text: string) =>
    [...document.querySelectorAll('[role="dialog"] .eigen-list-item')].find(
        (row) => row.firstChild?.textContent === text,
    );
const pickableByKeyboard = (row: Element | undefined) => row instanceof HTMLButtonElement && row.type === 'button';

// The number format the last batch written set.
const written = (batches: Op[][]) => {
    const op = batches.at(-1)?.[0];
    return op?.kind === 'format' && 'ranges' in op ? op.set?.fa : undefined;
};

const formats = (context: SheetsContext) => context.sheets[0]?.data?.[0]?.map((c) => c?.ct?.fa);

test('Custom number formats keeps the dialog contract', async () => {
    const form = sheetDialogForm((d) => d.showDialog(createElement(CustomNumberFormats)), A1_FORMATTED);
    await expectFormContract({
        kind: 'dialog',
        render: form.render,
        submitLabel: 'Apply',
        firstField: PATTERN,
        onSubmit: form.write,
        makeChanged: () => type(PATTERN, '0.0'),
        makeInvalid: () => type(PATTERN, '0[Red'),
        invalidField: PATTERN,
        savesAtOnce: true,
    });
});

test('Apply sets the pattern on the selection and closes', async () => {
    const dialog = await openNumberFormats();
    expect(dialog.dialogs()).toHaveLength(1);
    expect(dialog.title()).toBe('Custom number formats');
    expect(dialog.footer()).toEqual(['Cancel', 'Apply']);
    expect(dialog.button('Apply')?.dataset.size).toBe('default');
    expect(document.querySelector('[data-slot="dialog-close"]')).not.toBeNull();
    expect(dialog.field(PATTERN).value).toBe('#,##0.00');
    await dialog.type(PATTERN, '0.0');
    expect(dialog.dialogs()[0]?.textContent).toContain('Preview: 1234.5');
    await dialog.click('Apply');
    expect(dialog.applied()).toEqual([
        [{ kind: 'format', sheet: 'id_1', ranges: [[0, 0, 0, 1]], set: { fa: '0.0' }, clear: [] }],
    ]);
    expect(dialog.dialogs()).toHaveLength(0);
});

test('Enter in the pattern field applies it', async () => {
    const dialog = await openNumberFormats();
    await dialog.type(PATTERN, '0%');
    await act(async () => pressEnter(dialog.field(PATTERN)));
    expect(written(dialog.applied())).toBe('0%');
    expect(dialog.dialogs()).toHaveLength(0);
});

test('a pattern numfmt refuses says why as it is typed, and Apply keeps the typed text', async () => {
    const dialog = await openNumberFormats();
    await dialog.type(PATTERN, '0[Red');
    expect(dialog.dialogs()[0]?.textContent).toContain('Illegal character');
    await act(async () => pressEnter(dialog.field(PATTERN)));
    expect(formats(dialog.context())).toEqual(['#,##0.00', undefined]);
    expect(dialog.field(PATTERN).value).toBe('0[Red');
    expect(dialog.dialogs()).toHaveLength(1);
});

test('an empty pattern says so only once Apply is pressed', async () => {
    const dialog = await openNumberFormats();
    await dialog.type(PATTERN, '');
    expect(document.querySelector('[data-slot="field-error"]')).toBeNull();
    await dialog.click('Apply');
    expect(document.querySelector('[data-slot="field-error"]')?.textContent).toBe('Enter a number format');
    expect(document.activeElement).toBe(dialog.field(PATTERN));
    expect(formats(dialog.context())).toEqual(['#,##0.00', undefined]);
});

test('Cancel closes and leaves the format', async () => {
    const dialog = await openNumberFormats();
    await dialog.type(PATTERN, '0');
    await dialog.click('Cancel');
    expect(formats(dialog.context())).toEqual(['#,##0.00', undefined]);
    expect(dialog.dialogs()).toHaveLength(0);
});

test('a preset row fills the pattern field, and the keyboard can pick it', async () => {
    const dialog = await openNumberFormats();
    const row = presetRow('0.00%');
    expect(pickableByKeyboard(row)).toBe(true);
    await act(async () => row?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(dialog.field(PATTERN).value).toBe('0.00%');
    // The preset in use is marked, as in the other format dialogs.
    expect(presetRow('0.00%')?.classList).toContain('eigen-list-item-active');
    expect(document.querySelectorAll('[role="dialog"] .eigen-list-item-active')).toHaveLength(1);
    expect(dialog.dialogs()).toHaveLength(1);
});
