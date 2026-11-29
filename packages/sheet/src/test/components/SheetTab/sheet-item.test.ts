// A sheet tab's Hide hides its sheet, unless it is the last one shown: the workbook always shows one, so Hide then
// warns that it can't and leaves the sheet as it was. Delete asks first, and refuses the same way, also when a peer's
// delete made its sheet the last one shown while its confirm was open. A name the rename refuses, such as an empty one,
// shows an error toast with the reason and puts the old name back, and Enter on it gives the keys back to the grid.
// Escape puts the old name back too, without the toast.

import { afterEach, expect, spyOn, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { SheetItem } = await import('../../../components/SheetTab/SheetItem');
const { applyBatch } = await import('../../../state/modules/apply-ops');
const { toast } = await import('sonner');

const toastError = spyOn(toast, 'error');
afterEach(() => toastError.mockClear());

type Sheet = import('../../../state').Sheet;

const sheet = (id: string, name: string): Sheet => ({ id, name, order: 0, config: {}, data: [[null]] });

// The tabs of these sheets.
const renderTabs = (sheets: Sheet[]) =>
    renderSheetDialog(
        () => {},
        { sheets, currentSheetId: sheets[0]?.id, allowEdit: true },
        (ctx) => ctx.book.sheets().map((s) => createElement(SheetItem, { key: s.id, sheet: s })),
    );

// The tabs of these sheets, with the first one's menu opened by a right click.
async function openTabMenu(sheets: Sheet[]) {
    const dialog = await renderTabs(sheets);
    await act(async () => {
        document
            .querySelector('[role="button"]')
            ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const hide = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === 'Hide');
    if (!hide) throw new Error('no Hide item');
    await act(async () => hide.click());
    return dialog;
}

test('Hide hides a sheet while another one is shown', async () => {
    const dialog = await openTabMenu([sheet('a', 'First'), sheet('b', 'Second')]);
    expect(dialog.context().sheets.map((s) => s.hide)).toEqual([1, undefined]);
    expect(dialog.dialogs()).toHaveLength(0);
});

test('Hide on the last shown sheet warns and keeps the sheet', async () => {
    const dialog = await openTabMenu([sheet('a', 'Only')]);
    expect(dialog.context().sheets[0]?.hide).toBeUndefined();
    expect(dialog.context().warning).toContain('To hide this sheet');
    expect(dialog.context().warning).not.toContain('delete');
});

test('an empty name shows an error toast with the reason and keeps the old name', async () => {
    const dialog = await renderTabs([sheet('a', 'First')]);
    const name = document.querySelector<HTMLElement>('[role="button"] span');
    if (!name) throw new Error('no tab name');
    await act(async () => name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await act(async () => {
        name.innerText = '';
        name.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(toastError).toHaveBeenCalledWith('Sheet name cannot be empty');
    expect(dialog.dialogs()).toHaveLength(0);
    expect(dialog.context().sheets[0]?.name).toBe('First');
    expect(name.innerText).toBe('First');
});

test('Enter on a name the rename refuses gives the keys back to the grid', async () => {
    const dialog = await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    const name = document.querySelector<HTMLElement>('[role="button"] span');
    if (!name) throw new Error('no tab name');
    await act(async () => name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    expect(document.activeElement).toBe(name);
    await act(async () => {
        name.innerText = 'Second';
        name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(dialog.context().sheets[0]?.name).toBe('First');
    expect(name.innerText).toBe('First');
    expect(document.activeElement?.id).toBe('sheet-rich-text-editor');
});

test('Escape in a rename puts the old name back, saves nothing and gives the keys to the grid', async () => {
    const dialog = await renderTabs([sheet('a', 'First')]);
    const name = document.querySelector<HTMLElement>('[role="button"] span');
    if (!name) throw new Error('no tab name');
    await act(async () => name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await act(async () => {
        name.innerText = 'Typed';
        name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(name.innerText).toBe('First');
    expect(name.contentEditable).toBe('false');
    expect(document.activeElement?.id).toBe('sheet-rich-text-editor');
    await act(async () => name.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(dialog.context().sheets[0]?.name).toBe('First');
    expect(toastError).not.toHaveBeenCalled();
});

// Picks a row of the first tab's menu, and waits out the tick after which Radix runs its close focus.
async function pick(row: string) {
    await act(async () => {
        document
            .querySelector('[role="button"]')
            ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === row);
    if (!item) throw new Error(`no ${row} item`);
    await act(async () => item.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
}

test('Duplicate leaves the focus on the grid, so the next keys reach a cell and not the menu', async () => {
    await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    await pick('Duplicate');
    expect(document.activeElement?.id).toBe('sheet-rich-text-editor');
});

test('Delete removes the sheet once confirmed', async () => {
    const dialog = await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    await pick('Delete');
    await dialog.click('Delete');
    expect(dialog.context().sheets.map((s) => s.id)).toEqual(['b']);
    expect(dialog.dialogs()).toHaveLength(0);
});

test('Rename puts the focus in the name with the name selected, so typing replaces it', async () => {
    await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    await pick('Rename');
    expect(document.activeElement).toBe(document.querySelector('[role="button"] span'));
    expect(window.getSelection()?.toString()).toBe('First');
});

test('a delete confirmed after a peer deleted the other sheet refuses with the reason, and the confirm closes', async () => {
    const dialog = await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    await pick('Delete');
    expect(dialog.title()).toBe('Delete sheet?');
    expect(dialog.dialogs()[0]?.querySelector('strong')?.textContent).toBe('First');
    expect(dialog.footer()).toEqual(['Cancel', 'Delete']);
    expect(dialog.button('Delete')?.dataset.variant).toBe('destructive');
    await dialog.setContext((ctx) => {
        applyBatch(ctx, [{ op: 'deleteSheet', id: 'b', path: [], value: { id: 'b' } }]);
    });
    await dialog.click('Delete');
    expect(dialog.context().sheets.map((s) => s.id)).toEqual(['a']);
    expect(dialog.context().warning).toContain('To delete this sheet');
    expect(dialog.dialogs()).toHaveLength(0);
});

test('the tab of the sheet on show is the current one, and only it', async () => {
    await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    const tabs = [...document.querySelectorAll('[role="button"]')].filter((tab) => tab.querySelector('span'));
    expect(tabs.map((tab) => tab.getAttribute('aria-current'))).toEqual(['true', null]);
});
