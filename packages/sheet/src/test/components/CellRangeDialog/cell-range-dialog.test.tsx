// The range picker keeps the dialog contract where a picker can: it opens on its field, and Enter or Cmd+Enter selects
// the range. It has no X, and Esc and Cancel open its opener again rather than close, so the opener's tests cover
// those. Select waits until there is a range, and a typed range Sheets can't read, or one on a sheet the book lacks,
// says why under the field.

import { expect, mock, test } from 'bun:test';
import { expectFormContract, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog, sheetDialogForm } = await import('../sheet-dialog');
const { CellRangeDialog } = await import('../../../components/CellRangeDialog');
const { InputBox } = await import('../../../components/SheetOverlay/InputBox');
type Dialogs = Parameters<Parameters<typeof sheetDialogForm>[0]>[0];

const RANGE = 'Cell range';

// The opener the picker hands the slot back to, as the link dialog does with the pick.
let slot: Dialogs | undefined;
const reopen = () => slot?.showDialog(createElement('p', null, 'The opener'));
const select = mock((_range: string) => reopen());
const cancel = mock(reopen);

const openPicker = (d: Dialogs) => {
    slot = d;
    d.showNonModalDialog(createElement(CellRangeDialog, { value: '', onConfirm: select, onCancel: cancel }), {
        onEscape: cancel,
    });
};

test('the range picker keeps the dialog contract', async () => {
    const form = sheetDialogForm(openPicker);
    await expectFormContract({
        kind: 'dialog',
        render: form.render,
        submitLabel: 'Select',
        firstField: RANGE,
        onSubmit: select,
        makeChanged: () => type(RANGE, 'sheet!A1:B2'),
        makeInvalid: () => type(RANGE, 'A1:'),
        invalidField: RANGE,
        savesAtOnce: true,
        except: {
            enter: 'Select hands the slot to the opener at once, so a second Enter finds no picker; tested below',
            close: 'the picker has no X, and Esc and Cancel open its opener again',
            discard: 'a pick is not typed input, and Esc and Cancel open its opener again',
        },
    });
});

test('Select waits until there is a range, and Enter hands the opener what was typed', async () => {
    select.mockClear();
    const dialog = await renderSheetDialog(openPicker);
    expect(dialog.footer()).toEqual(['Cancel', 'Select']);
    expect(dialog.button('Select')?.disabled).toBe(true);
    await dialog.type(RANGE, 'sheet!B2');
    await act(async () => pressEnter(dialog.field(RANGE)));
    expect(select.mock.calls).toEqual([['sheet!B2']]);
    expect(document.body.textContent).toContain('The opener');
});

test('a range on a sheet the book lacks says why, and Enter keeps the picker', async () => {
    select.mockClear();
    const dialog = await renderSheetDialog(openPicker);
    await dialog.type(RANGE, 'Nowhere!B2');
    expect(dialog.field(RANGE).getAttribute('aria-invalid')).toBe('true');
    await act(async () => pressEnter(dialog.field(RANGE)));
    expect(select).not.toHaveBeenCalled();
});

test('the grid knows of the pick while the picker is open, and no longer once its opener is back', async () => {
    const dialog = await renderSheetDialog(openPicker);
    expect(dialog.context().pickingRange).toBe(true);
    await dialog.click('Cancel');
    expect(dialog.context().pickingRange).toBeUndefined();
});

// Whichever dialog takes the slot, the editor comes back: it must not stay off-screen for good.
test('the cell editor waits off-screen only while the picker holds the slot', async () => {
    const B3 = { row: [2, 2], column: [1, 1], row_focus: 2, column_focus: 1 };
    const dialog = await renderSheetDialog(
        () => {},
        { selections: [B3] },
        () => createElement(InputBox),
    );
    const parked = () => document.querySelector<HTMLElement>('.sheet-input-box')?.style.left === '-10000px';
    expect(parked()).toBe(false);
    await dialog.show(openPicker);
    expect(parked()).toBe(true);
    await dialog.show((d) => d.showConfirm({ title: 'Delete sheet?', description: 'A question', onConfirm: () => {} }));
    expect(dialog.dialogs()[0]?.textContent).toContain('A question');
    expect(parked()).toBe(false);
});
