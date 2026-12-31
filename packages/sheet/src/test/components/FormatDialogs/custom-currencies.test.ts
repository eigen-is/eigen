// The Custom currencies dialog keeps the dialog contract. It builds a currency format from a symbol and a layout, and
// Apply sets it on the selection and closes. Typing in the symbol field filters the list by name or code, and picking a
// currency from the list takes its symbol and its side of the number. With no symbol, Apply says so under the field.

import { expect, test } from 'bun:test';
import type { Op } from '@workspace/lib/sheets/ops';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';

installHappyDom();

const { act, createElement } = await import('react');
const { pickableByKeyboard, presetRow, renderSheetDialog, sheetDialogForm } = await import('../sheet-dialog');
const { CustomCurrencies } = await import('../../../components/FormatDialogs/CustomCurrencies');
const { CURRENCIES } = await import('../../../state');
type SheetsContext = import('../../state/factories/context').SheetsContext;

// The number format the last batch written set.
const written = (batches: Op[][]) => {
    const op = batches.at(-1)?.[0];
    return op?.kind === 'format' && 'ranges' in op ? op.set?.fa : undefined;
};

const SYMBOL = 'Currency symbol';

const rowNames = () =>
    [...document.querySelectorAll('[role="dialog"] .eigen-list-item')].map((row) => row.firstChild?.textContent);

// The sample a currency row shows beside its name: 1000.12 in that currency's format.
const rowSample = (name: string) => presetRow(name)?.lastChild?.textContent;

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

test('Apply sets the currency format of the typed symbol and closes', async () => {
    const dialog = await openCurrencies();
    expect(dialog.dialogs()).toHaveLength(1);
    expect(dialog.title()).toBe('Custom currencies');
    expect(dialog.footer()).toEqual(['Cancel', 'Apply']);
    expect(dialog.button('Apply')?.dataset.size).toBe('default');
    expect(document.querySelector('[data-slot="dialog-close"]')).not.toBeNull();
    expect(dialog.field(SYMBOL).value).toBe('€');
    await dialog.type(SYMBOL, 'kr');
    await dialog.click('Apply');
    expect(written(dialog.applied())).toBe('[$kr]#,##0.00');
    expect(dialog.dialogs()).toHaveLength(0);
});

test('Enter in the symbol field applies it', async () => {
    const dialog = await openCurrencies();
    await dialog.type(SYMBOL, '$');
    await act(async () => pressEnter(dialog.field(SYMBOL)));
    expect(written(dialog.applied())).toBe('$#,##0.00');
    expect(dialog.dialogs()).toHaveLength(0);
});

test('typing filters the list, and a currency picked by mouse or keyboard takes its symbol and side', async () => {
    const dialog = await openCurrencies();
    await dialog.type(SYMBOL, 'swed');
    expect(rowNames()).toEqual(['Swedish Krona']);
    const row = presetRow('Swedish Krona');
    expect(pickableByKeyboard(row)).toBe(true);
    await act(async () => row?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(dialog.field(SYMBOL).value).toBe('kr');
    await dialog.click('Apply');
    expect(written(dialog.applied())).toBe('#,##0.00 [$kr]');
});

test.each([
    ['EUR', 'Euro'],
    ['gbp', 'British Pound'],
    ['JPY', 'Japanese Yen'],
    ['ngultrum', 'Bhutanese Ngultrum'],
    ['trinidad and', 'Trinidad and Tobago Dollar'],
    ['saint', 'Saint Helena Pound'],
    ['tome and', 'Sao Tome and Principe Dobra'],
])('typing %s finds %s, by its code or its name', async (typed, name) => {
    const dialog = await openCurrencies();
    await dialog.type(SYMBOL, typed);
    expect(rowNames()).toEqual([name]);
});

test('the euro is the first in the list, and the rest follow by name', async () => {
    await openCurrencies();
    expect(rowNames().slice(0, 3)).toEqual(['Euro', 'Afghan Afghani', 'Albanian Lek']);
});

test('every currency has a code and a name of its own', () => {
    expect(new Set(CURRENCIES.map((currency) => currency.code)).size).toBe(CURRENCIES.length);
    expect(new Set(CURRENCIES.map((currency) => currency.name)).size).toBe(CURRENCIES.length);
});

// A question mark in a symbol is what a lost character leaves behind, and the cell would show it as typed.
test('no currency in the list has a question mark in its symbol', () => {
    expect(CURRENCIES.filter((currency) => currency.value.includes('?')).map((currency) => currency.name)).toEqual([]);
});

test('the list shows a currency with its own symbol, before or after the number', async () => {
    await openCurrencies();
    expect(rowSample('Thai Baht')).toBe('฿1,000.12');
    expect(rowSample('Polish Zloty')).toBe('1,000.12 zł');
    expect(rowSample('Panamanian Balboa')).toBe('B/.1,000.12');
    // The mark in soʻm is the letter U+02BB, not a quote character.
    expect(rowSample('Uzbekistani Som')).toBe('so\u02BBm1,000.12');
});

test('spaces around the symbol are left out', async () => {
    const dialog = await openCurrencies();
    await dialog.type(SYMBOL, ' kr ');
    await dialog.click('Apply');
    expect(written(dialog.applied())).toBe('[$kr]#,##0.00');
});

// A format can't hold a hyphen or a ] in a symbol, so one of only those is none.
test.each(['', ' ', '-]'])('with %p as the symbol, Enter says so under the field and stays open', async (typed) => {
    const dialog = await openCurrencies();
    await dialog.type(SYMBOL, typed);
    expect(document.querySelector('[data-slot="field-error"]')).toBeNull();
    await act(async () => pressEnter(dialog.field(SYMBOL)));
    expect(document.querySelector('[data-slot="field-error"]')?.textContent).toBe('Add a currency symbol');
    expect(format(dialog.context())).toBeUndefined();
    expect(dialog.dialogs()).toHaveLength(1);
});

test('the layout select has a name', async () => {
    await openCurrencies();
    expect(field('Layout').getAttribute('role')).toBe('combobox');
});
