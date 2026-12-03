// The Custom date and time formats dialog keeps the dialog contract, opening on its first separator rather than a chip.
// It edits a date pattern as chips and separator text, previews it on a fixed date, and Apply sets it on the selection
// and closes. A pattern numfmt can't read says why under the fields and keeps what was typed. A preset replaces the
// whole pattern.

import { expect, test } from 'bun:test';
import type { Op } from '@workspace/lib/sheets/ops';
import { expectFormContract, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog, sheetDialogForm } = await import('../sheet-dialog');
const { CustomDateTimeFormats } = await import('../../../components/FormatDialogs/CustomDateTimeFormats');
type SheetsContext = import('../../state/factories/context').SheetsContext;

// The number format the last batch written set.
const written = (batches: Op[][]) => {
    const op = batches.at(-1)?.[0];
    return op?.kind === 'format' && 'ranges' in op ? op.set?.fa : undefined;
};

// A preset row by its first text. A browser clicks a focused button on Enter or Space, and type="button" keeps that
// click from submitting the form, so a row that is such a button can be picked from the keyboard.
const presetRow = (text: string) =>
    [...document.querySelectorAll('[role="dialog"] .eigen-list-item')].find(
        (row) => row.firstChild?.textContent === text,
    );
const pickableByKeyboard = (row: Element | undefined) => row instanceof HTMLButtonElement && row.type === 'button';

const SEPARATOR = 'Separator text';

// A1 selected, holding a number with no date format, so the dialog opens on dd/MM/yyyy.
const A1_NUMBER = {
    sheets: [{ name: 'sheet', id: 'id_1', order: 0, config: {}, data: [[{ v: 45000, m: '45000' }]] }],
    selections: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }],
    editingCellPosition: [],
};
const openDateTimeFormats = () =>
    renderSheetDialog((d) => d.showDialog(createElement(CustomDateTimeFormats)), A1_NUMBER);

const format = (context: SheetsContext) => context.sheets[0]?.data?.[0]?.[0]?.ct?.fa;

test('Custom date and time formats keeps the dialog contract', async () => {
    const form = sheetDialogForm((d) => d.showDialog(createElement(CustomDateTimeFormats)), A1_NUMBER);
    await expectFormContract({
        kind: 'dialog',
        render: form.render,
        submitLabel: 'Apply',
        firstField: SEPARATOR,
        onSubmit: form.write,
        makeChanged: () => type(SEPARATOR, '-'),
        makeInvalid: () => type(SEPARATOR, '.,'),
        invalidField: SEPARATOR,
        savesAtOnce: true,
    });
});

test('Apply sets the pattern on the selection and closes', async () => {
    const dialog = await openDateTimeFormats();
    expect(dialog.dialogs()).toHaveLength(1);
    expect(dialog.title()).toBe('Custom date and time formats');
    expect(dialog.footer()).toEqual(['Cancel', 'Apply']);
    expect(dialog.button('Apply')?.dataset.size).toBe('default');
    expect(document.querySelector('[data-slot="dialog-close"]')).not.toBeNull();
    expect(dialog.dialogs()[0]?.textContent).toContain('Preview: 05/08/1930');
    await dialog.type(SEPARATOR, '-');
    await dialog.click('Apply');
    expect(written(dialog.applied())).toBe('dd-MM/yyyy');
    expect(dialog.dialogs()).toHaveLength(0);
});

test('Enter in a separator field applies the pattern', async () => {
    const dialog = await openDateTimeFormats();
    await dialog.type(SEPARATOR, '.');
    await act(async () => pressEnter(dialog.field(SEPARATOR)));
    expect(written(dialog.applied())).toBe('dd.MM/yyyy');
    expect(dialog.dialogs()).toHaveLength(0);
});

test('a preset row replaces the pattern, and the keyboard can pick it', async () => {
    const dialog = await openDateTimeFormats();
    const row = presetRow('1930-08-05');
    expect(pickableByKeyboard(row)).toBe(true);
    await act(async () => row?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(dialog.dialogs()[0]?.textContent).toContain('Preview: 1930-08-05');
    await dialog.click('Apply');
    expect(written(dialog.applied())).toBe('yyyy-MM-dd');
});

test('the insert menu lists the tokens by group, and a pick adds the token with its first variant', async () => {
    const dialog = await openDateTimeFormats();
    await act(async () =>
        document
            .querySelector('[aria-label="Insert token"]')
            ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })),
    );
    const items = [...document.querySelectorAll('[role="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual([
        'Day',
        'Month',
        'Year',
        'Hour',
        'Minute',
        'Second',
        'Millisecond',
        'a.m./p.m.',
        'Elapsed hours',
        'Elapsed minutes',
        'Elapsed seconds',
        'Separator text',
    ]);
    await act(async () =>
        items.find((item) => item.textContent === 'Hour')?.dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    await dialog.click('Apply');
    expect(written(dialog.applied())).toBe('dd/MM/yyyyHH');
});
test('a pattern numfmt refuses says so as it is typed, and Apply keeps the typed text', async () => {
    const dialog = await openDateTimeFormats();
    await dialog.type(SEPARATOR, '.,');
    expect(dialog.dialogs()[0]?.textContent).toContain('Illegal format');
    await act(async () => pressEnter(dialog.field(SEPARATOR)));
    expect(format(dialog.context())).toBeUndefined();
    expect(dialog.field(SEPARATOR).value).toBe('.,');
    expect(dialog.dialogs()).toHaveLength(1);
});

test('Cancel closes and leaves the format', async () => {
    const dialog = await openDateTimeFormats();
    await dialog.click('Cancel');
    expect(format(dialog.context())).toBeUndefined();
    expect(dialog.dialogs()).toHaveLength(0);
});
