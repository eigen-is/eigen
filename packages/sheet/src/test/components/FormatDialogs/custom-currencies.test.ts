// The Custom currencies dialog keeps the dialog contract. It builds a currency format from a symbol and a layout, and
// Apply sets it on the selection and closes. Typing in the symbol field filters the list by name, and picking a
// currency from the list takes its symbol and its side of the number. With no symbol, Apply says so under the field.

import { expect, test } from 'bun:test';
import { expectFormContract, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog, sheetDialogForm } = await import('../sheet-dialog');
const { CustomCurrencies } = await import('../../../components/FormatDialogs/CustomCurrencies');
type SheetsContext = import('../../state/factories/context').SheetsContext;

const SYMBOL = 'Currency symbol';

// A1 selected, holding a number.
const A1_NUMBER = {
    sheets: [{ name: 'sheet', id: 'id_1', order: 0, config: {}, data: [[{ v: 1000, m: '1000' }]] }],
    selections: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }],
    editingCellPosition: [],
};
const openCurrencies = () => renderSheetDialog((d) => d.showDialog(createElement(CustomCurrencies)), A1_NUMBER);

const format = (context: SheetsContext) => context.sheets[0]?.data?.[0]?.[0]?.ct?.fa;

test('Custom currencies keeps the dialog contract', async () => {
    const form = sheetDialogForm((d) => d.showDialog(createElement(CustomCurrencies)), A1_NUMBER);
    await expectFormContract({
        kind: 'dialog',
        render: form.render,
        submitLabel: 'Apply',
        firstField: SYMBOL,
        onSubmit: form.write,
        makeChanged: () => type(SYMBOL, 'kr'),
        makeInvalid: () => type(SYMBOL, ''),
        invalidField: SYMBOL,
        savesAtOnce: true,
    });
});

test('with no symbol, Enter says so under the field and keeps the dialog open', async () => {
    const dialog = await openCurrencies();
    await dialog.type(SYMBOL, '');
    expect(document.querySelector('[data-slot="field-error"]')).toBeNull();
    await act(async () => pressEnter(dialog.field(SYMBOL)));
    expect(document.querySelector('[data-slot="field-error"]')?.textContent).toBe('Enter a currency symbol');
    expect(format(dialog.context())).toBeUndefined();
    expect(dialog.dialogs()).toHaveLength(1);
});
