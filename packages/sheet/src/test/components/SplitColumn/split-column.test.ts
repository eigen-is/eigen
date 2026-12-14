// The Split text dialog keeps the dialog contract. It previews the selected column cut at the ticked separators, each
// named in sentence case, and Apply writes the pieces across the row and closes. With nothing to split at, Apply says
// why under the separators. When the cells to the right hold data, Apply asks first, naming them, and the question
// stays open: only Replace overwrites them.

import { afterEach, expect, spyOn, test } from 'bun:test';
import { expectFormContract, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { SheetsContext } from '../../state/factories/context';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog, sheetDialogForm } = await import('../sheet-dialog');
const { SplitColumn } = await import('../../../components/SplitColumn');
type Cell = import('../../../state').Cell;

const consoleError = spyOn(console, 'error');
afterEach(() => consoleError.mockClear());

const cell = (v: string) => ({ v, m: v });

// A1:A2 selected.
const columnOf = (data: (Cell | null)[][]) => ({
    sheets: [{ name: 'sheet', id: 'id_1', order: 0, config: {}, data }],
    selections: [{ row: [0, 1], column: [0, 0], row_focus: 0, column_focus: 0 }],
});
const openSplitText = (data: (Cell | null)[][]) =>
    renderSheetDialog((d) => d.showDialog(createElement(SplitColumn)), columnOf(data));

const tick = (label: string) =>
    act(async () => {
        const name = [...document.querySelectorAll('[role="dialog"] label')].find((l) => l.textContent === label);
        document.getElementById(name?.getAttribute('for') ?? '')?.click();
    });

const preview = () =>
    [...document.querySelectorAll('[role="dialog"] table tr')].map((tr) =>
        [...tr.querySelectorAll('td')].map((td) => td.textContent),
    );

const NAMES = [
    [cell('Ada,Lovelace'), null],
    [cell('Alan,Turing'), null],
];

test('Split text keeps the dialog contract', async () => {
    const form = sheetDialogForm((d) => d.showDialog(createElement(SplitColumn)), columnOf(NAMES));
    await expectFormContract({
        kind: 'dialog',
        render: form.render,
        submitLabel: 'Apply',
        firstField: 'Other separator',
        onSubmit: form.write,
        makeChanged: () => tick('Comma'),
        // A fresh dialog has no separator ticked.
        makeInvalid: async () => {},
        invalidField: 'Tab',
        savesAtOnce: true,
    });
});

const refusal = () => document.querySelector('[role="dialog"] [data-slot="field-error"]')?.textContent;

test('with nothing to split at, Apply says why and keeps the dialog', async () => {
    const dialog = await openSplitText(NAMES);
    await dialog.click('Apply');
    expect(refusal()).toBe('Choose a separator');
    await tick('Semicolon');
    expect(refusal()).toBeUndefined();
    await dialog.click('Apply');
    expect(refusal()).toBe('No selected cell holds these separators');
    await tick('Other');
    await dialog.click('Apply');
    expect(refusal()).toBe('Type the other separator');
    expect(document.activeElement).toBe(dialog.field('Other separator'));
    expect(row(dialog.context(), 0)).toEqual(['Ada,Lovelace', null]);
    expect(dialog.dialogs()).toHaveLength(1);
});

test('typing a separator beside Other ticks it', async () => {
    const dialog = await openSplitText([
        [cell('Ada|Lovelace'), null],
        [cell('Alan|Turing'), null],
    ]);
    await type('Other separator', '|');
    expect(preview()).toEqual([
        ['Ada', 'Lovelace'],
        ['Alan', 'Turing'],
    ]);
    await dialog.click('Apply');
    expect(dialog.dialogs()).toHaveLength(0);
});

test('a row whose pieces repeat previews every piece', async () => {
    await openSplitText([
        [cell('x,x'), null],
        [cell('y,z'), null],
    ]);
    await tick('Comma');
    expect(preview()).toEqual([
        ['x', 'x'],
        ['y', 'z'],
    ]);
    const duplicateKeys = consoleError.mock.calls.filter((call) => String(call[0]).includes('same key'));
    expect(duplicateKeys).toEqual([]);
});

const row = (context: SheetsContext, r: number) => context.sheets[0]?.data?.[r]?.slice(0, 2).map((c) => c?.v ?? null);

test('Cancel on the question leaves the data to the right', async () => {
    const dialog = await openSplitText([
        [cell('Ada,Lovelace'), cell('keep')],
        [cell('Alan,Turing'), null],
    ]);
    await tick('Comma');
    await dialog.click('Apply');
    await dialog.click('Cancel');
    expect(row(dialog.context(), 0)).toEqual(['Ada,Lovelace', 'keep']);
    expect(dialog.dialogs()).toHaveLength(0);
});
