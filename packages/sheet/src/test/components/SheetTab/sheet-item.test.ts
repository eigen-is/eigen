// A sheet tab: Rename puts the focus in the name, Escape puts the old name back and gives the keys to the grid, a name
// the rename refuses says why and puts the old name back, and the tab of the sheet on show is the current one. Hide and
// Delete refuse on the last shown sheet, Delete after its confirm too. A menu's row leaves the focus on the grid.

import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import type { Op } from '@workspace/lib/sheets/ops';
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

type Sheet = import('@workspace/lib/sheets').Sheet;

const sheet = (id: string, name: string): Sheet => ({ id, name, order: 0, config: {}, data: [[null]] });

// The tabs of these sheets.
const renderTabs = (sheets: Sheet[]) =>
    renderSheetDialog(
        () => {},
        { sheets, currentSheetId: sheets[0]?.id, allowEdit: true },
        (ctx) => ctx.book.sheets().map((s) => createElement(SheetItem, { key: s.id, id: s.id })),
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

test('an Enter that finishes a composed word keeps the rename open', async () => {
    await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    await pick('Rename');
    const name = document.activeElement;
    const enter = (init: KeyboardEventInit) =>
        act(async () => name?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init })));
    await enter({ keyCode: 229 });
    expect(document.activeElement?.id).toBe('');
    await enter({});
    expect(document.activeElement?.id).toBe('sheet-rich-text-editor');
});

// Right-clicks the first tab.
const openMenu = () =>
    act(async () => {
        document
            .querySelector('[role="button"]')
            ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });

// Picks a row of the first tab's menu, and waits out the tick after which Radix runs its close focus.
async function pick(row: string) {
    await openMenu();
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === row);
    if (!item) throw new Error(`no ${row} item`);
    await act(async () => item.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
}

test('every row of the menu leads with an icon, as in the other menus', async () => {
    await renderTabs([sheet('a', 'First')]);
    await openMenu();
    const bare = [...document.querySelectorAll('[role="menuitem"]')].filter((row) => !row.querySelector('svg.lucide'));
    expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(7);
    expect(bare.map((row) => row.textContent)).toEqual([]);
});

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

test('Hide hides the sheet while another one is shown', async () => {
    const dialog = await renderTabs([sheet('a', 'One'), sheet('b', 'Two')]);
    await pick('Hide');
    expect(dialog.applied()).toEqual([[{ kind: 'record', sheet: 'a', type: 'sheet', id: 'a', set: { hide: 1 } }]]);
    expect(dialog.context().warning).toBeUndefined();
});

test.each([
    ['Hide', 'A workbook always shows at least one sheet. To hide this sheet, add a sheet or show a hidden one first.'],
    [
        'Delete',
        'A workbook always shows at least one sheet. To delete this sheet, add a sheet or show a hidden one first.',
    ],
])('%s on the last shown sheet warns and keeps the sheet', async (row, warning) => {
    const dialog = await renderTabs([sheet('a', 'Only')]);
    await pick(row);
    expect(dialog.applied()).toEqual([]);
    expect(dialog.dialogs().length).toBe(0);
    expect(dialog.context().warning).toBe(warning);
});

// Double-clicks the first tab's name, types `text` into it and leaves it with `leave`.
async function rename(text: string, leave: () => Event) {
    const name = document.querySelector<HTMLElement>('[role="button"] span');
    if (!name) throw new Error('no tab name');
    await act(async () => name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await act(async () => {
        name.innerText = text;
        name.dispatchEvent(leave());
    });
    return name;
}

test('a name the tab takes applies one rename', async () => {
    const dialog = await renderTabs([sheet('a', 'First')]);
    await rename('Totals', () => new FocusEvent('focusout', { bubbles: true }));
    expect(dialog.applied()).toEqual([
        [{ kind: 'record', sheet: 'a', type: 'sheet', id: 'a', set: { name: 'Totals' } }],
    ]);
});

test('an empty name says why and keeps the old name', async () => {
    const dialog = await renderTabs([sheet('a', 'First')]);
    const name = await rename('', () => new FocusEvent('focusout', { bubbles: true }));
    expect(dialog.context().warning).toBe('Sheet name cannot be empty');
    expect(dialog.dialogs()).toHaveLength(0);
    expect(dialog.applied()).toEqual([]);
    expect(name.innerText).toBe('First');
});

test('a pasted line break leaves the tab showing the name on one line, a space between, as the rename stores it', async () => {
    const dialog = await renderTabs([sheet('a', 'First')]);
    const name = document.querySelector<HTMLElement>('[role="button"] span');
    if (!name) throw new Error('no tab name');
    await act(async () => name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await act(async () => {
        // A paste lays its lines out as blocks, which read back with a line break between them.
        name.innerHTML = '<div>Line one</div><div>Line two</div>';
        name.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(dialog.applied()).toEqual([
        [{ kind: 'record', sheet: 'a', type: 'sheet', id: 'a', set: { name: 'Line one Line two' } }],
    ]);
    expect(name.innerHTML).toBe('Line one Line two');
});

test('Enter on a name the rename refuses gives the keys back to the grid', async () => {
    const dialog = await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    const name = await rename(
        'second',
        () => new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    expect(dialog.context().warning).toBe('Another sheet already has this name');
    expect(dialog.applied()).toEqual([]);
    expect(name.innerText).toBe('First');
    expect(document.activeElement?.id).toBe('sheet-rich-text-editor');
});

test('Delete removes the sheet once confirmed', async () => {
    const dialog = await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    await pick('Delete');
    await dialog.click('Delete');
    expect(dialog.applied()).toEqual([[{ kind: 'sheet', delete: ['a'] }]]);
    expect(dialog.dialogs()).toHaveLength(0);
});

test('a delete confirmed after a peer deleted the other sheet refuses with the reason, and the confirm closes', async () => {
    const dialog = await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    await pick('Delete');
    expect(dialog.title()).toBe('Delete sheet?');
    await dialog.setContext((ctx) => {
        ctx.sheets = ctx.sheets.filter(({ id }) => id !== 'b');
    });
    await dialog.click('Delete');
    expect(dialog.applied()).toEqual([]);
    expect(dialog.context().warning).toContain('To delete this sheet');
    expect(dialog.dialogs()).toHaveLength(0);
});

// The new tab place a batch's op sets, or none.
const placed = (op: Op | undefined) => (op?.kind === 'record' && op.type === 'sheet' && op.set.order) || '';

test('Move right places the tab after the next one', async () => {
    const dialog = await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    await pick('Move right');
    const [[op]] = dialog.applied();
    const [, second] = dialog.context().book.sheets();
    expect(placed(op) > second.fields.order).toBe(true);
});

test('a tab dropped on another lands before it', async () => {
    const dialog = await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    const [first] = document.querySelectorAll('[role="button"]');
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(drop, { dataTransfer: { getData: () => 'b' } });
    await act(async () => first?.dispatchEvent(drop));
    const [[op]] = dialog.applied();
    const [one] = dialog.context().book.sheets();
    expect(op).toMatchObject({ kind: 'record', sheet: 'b', type: 'sheet', id: 'b' });
    expect(placed(op) < one.fields.order).toBe(true);
});

// A dragged file carries no sheet, and the browser would open it in place of the app.
test('a file dropped on a tab moves no sheet and is not left to the browser', async () => {
    const dialog = await renderTabs([sheet('a', 'First'), sheet('b', 'Second')]);
    const [first] = document.querySelectorAll('[role="button"]');
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(drop, { dataTransfer: { getData: () => '' } });
    await act(async () => first?.dispatchEvent(drop));
    expect(drop.defaultPrevented).toBe(true);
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
