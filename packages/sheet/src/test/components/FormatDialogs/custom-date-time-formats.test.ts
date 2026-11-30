// The Custom date and time formats dialog keeps the dialog contract, opening on its first separator rather than a chip.
// It edits a date pattern as chips and separator text, previews it on a fixed date, and Apply sets it on the selection
// and closes. A pattern numfmt can't read says why under the fields and keeps what was typed. A preset replaces the
// whole pattern.

import { expect, test } from 'bun:test';
import { expectFormContract, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog, sheetDialogForm } = await import('../sheet-dialog');
const { CustomDateTimeFormats } = await import('../../../components/FormatDialogs/CustomDateTimeFormats');
type SheetsContext = import('../../state/factories/context').SheetsContext;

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
