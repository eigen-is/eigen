// A sheet tab: Rename puts the focus in the name, Escape puts the old name back and gives the keys to the grid, and the
// tab of the sheet on show is the current one. A menu's row leaves the focus on the grid.

import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { SheetItem } = await import('../../../components/SheetTab/SheetItem');
const { toast } = await import('sonner');

const toastError = spyOn(toast, 'error');
// The spy goes when the file ends, so a later file's spy starts with no calls of this one's.
afterAll(() => toastError.mockRestore());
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

test('Rename puts the focus in the name with the name selected, so typing replaces it', async () => {
    await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    await pick('Rename');
    expect(document.activeElement).toBe(document.querySelector('[role="button"] span'));
    expect(window.getSelection()?.toString()).toBe('First');
});

test('the tab of the sheet on show is the current one, and only it', async () => {
    await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    const tabs = [...document.querySelectorAll('[role="button"]')].filter((tab) => tab.querySelector('span'));
    expect(tabs.map((tab) => tab.getAttribute('aria-current'))).toEqual(['true', null]);
});

test('Hide says a sheet writer is not available yet, and leaves the tabs as they were', async () => {
    const dialog = await renderTabs([sheet('a', 'One'), sheet('b', 'Two')]);
    await pick('Hide');
    expect(dialog.context().warning).toBe('Hiding a sheet is not available yet.');
    expect(dialog.applied()).toEqual([]);
});

test('Duplicate applies one copy of its sheet, placed between it and the next tab', async () => {
    const dialog = await renderTabs([sheet('a', 'One'), sheet('b', 'Two')]);
    await pick('Duplicate');
    const [batch] = dialog.applied();
    const [one, two] = dialog.context().book.sheets();
    expect(batch).toEqual([{ kind: 'sheet', copy: 'a', id: expect.any(String), order: expect.any(String) }]);
    const [op] = batch ?? [];
    if (op?.kind !== 'sheet' || !('copy' in op)) throw new Error('no copy');
    expect(op.order > one.fields.order && op.order < two.fields.order).toBe(true);
    expect(dialog.context().warning).toBeUndefined();
});
