import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, openSubmenu, rowLabel } from '@workspace/ui/test/menu-rows';
import type { SheetSpec } from '../../book';
import { listRule } from '../../state/factories/validations';
import { workers } from '../../workers';

installHappyDom();

const { act } = await import('react');
const { toast } = await import('sonner');
const { CELL_EDITOR, mountWorkbook } = await import('../mounted-workbook');

const toastError = spyOn(toast, 'error');
afterAll(() => {
    toastError.mockRestore();
});
afterEach(() => {
    toastError.mockClear();
});

// B3 selected, whose rule takes only yes, a no or a formula.
async function mount(cells?: SheetSpec['cells']) {
    const rule: DataValidationRule = { ...listRule(['yes', 'no']), reject: 1 };
    const records: SheetSpec['records'] = { validation: { v: { ranges: [[2, 1, 2, 1]], order: 'a0', rule } } };
    const grid = await mountWorkbook([{ id: 's1', name: 'One', cells, records }], () => null);
    await grid.pressCell(2, 1);
    const openMenu = async (label: string) => {
        const menu = [...grid.container.querySelectorAll('button[aria-haspopup="menu"]')].find(
            (button) => button.textContent === label,
        );
        await act(async () => {
            menu?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        });
    };
    // A line edit from the menu bar, whose post lands in a later task, as a real worker's does.
    const editLines = async (menu: string, submenu: string, label: string) => {
        workers.keep(true);
        await openMenu(menu);
        await openSubmenu(submenu);
        await clickRow(label);
        await act(async () => workers.deliver());
        workers.keep(false);
        await grid.shown();
    };
    const insertRow = () => editLines('Insert', 'Row', 'Insert 1 row above');
    const undo = async () => {
        await openMenu('Edit');
        const row = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (item) => rowLabel(item) === 'Undo',
        );
        await act(async () => row?.click());
        await grid.shown();
    };
    // Column A, from its first row.
    const column = () => Array.from({ length: 9 }, (_, row) => grid.book().sheet('s1')?.value(row, 0) ?? null);
    return { ...grid, openMenu, editLines, insertRow, undo, column };
}

type Grid = Awaited<ReturnType<typeof mount>>;

const fromMenuBar = (menu: string, submenu: string, row: string) => async (grid: Grid) => {
    await grid.openMenu(menu);
    await openSubmenu(submenu);
    await clickRow(row);
};
const fromRowHeader = (row: string) => async (grid: Grid) => {
    const at = { ...grid.at(2, 0), clientX: -5, button: 2 };
    await grid.send('.sheet-row-header', 'mousedown', at);
    await grid.send('.sheet-row-header', 'contextmenu', at);
    await clickRow(row);
};

const MENUS: [string, (grid: Grid) => Promise<void>][] = [
    ['Insert › Row', fromMenuBar('Insert', 'Row', 'Insert 1 row above')],
    ['Insert › Column', fromMenuBar('Insert', 'Column', 'Insert 1 column left')],
    ['Edit › Delete › Row', fromMenuBar('Edit', 'Delete', 'Row')],
    ['Edit › Delete › Column', fromMenuBar('Edit', 'Delete', 'Column')],
    ["Insert in a row header's menu", fromRowHeader('Insert 1 row above')],
    ["Delete in a row header's menu", fromRowHeader('Delete row')],
];

// A formula that takes a reference stays open under a press on a header, where any other text is saved by the press.
test.each(MENUS)('%s saves the formula being typed, then changes the lines', async (_, choose) => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, '=SUM(');
    await choose(grid);
    expect(grid.batches.map((ops) => ops.map(({ kind }) => kind).filter((kind) => kind !== 'format'))).toEqual([
        ['input'],
        ['lines'],
    ]);
    expect(grid.context().editingCellPosition).toEqual([]);
});

test.each(MENUS)('%s changes no line while a rule refuses the text, which stays open to fix', async (_, choose) => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, 'maybe');
    await choose(grid);
    expect(grid.batches).toEqual([]);
    expect([grid.context().editingCellPosition, grid.find(CELL_EDITOR).textContent]).toEqual([[2, 1], 'maybe']);
    // Radix hands the focus on a moment after a menu closes.
    await waitUntil(() => document.activeElement === grid.find(CELL_EDITOR), 'the focus on the cell');
});

const NAMES = { A1: 'one', A2: 'two', A3: 'three', A4: 'four' };

// The keys of a copy, a cut and a paste, each with the clipboard event a browser fires after it.
async function clipboard(grid: Grid, type: 'copy' | 'cut' | 'paste', clipboardData = new DataTransfer()) {
    const key = { copy: 'c', cut: 'x', paste: 'v' }[type];
    await grid.key(CELL_EDITOR, { key, code: `Key${key.toUpperCase()}`, ctrlKey: true });
    await act(async () => {
        const event = new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true });
        grid.find(CELL_EDITOR).dispatchEvent(event);
    });
    await grid.shown();
    return clipboardData;
}

test.each([
    ['copy', ['one', null, 'two', 'three', 'four', null, 'four', null, null]],
    ['cut', ['one', null, 'two', 'three', null, null, 'four', null, null]],
] as const)('a paste after a %s lands the cell from where Insert › Row moved it', async (type, column) => {
    const grid = await mount(NAMES);
    await grid.pressCell(3, 0);
    const held = await clipboard(grid, type);
    await grid.pressCell(1, 0);
    await grid.insertRow();
    await grid.pressCell(6, 0);
    await clipboard(grid, 'paste', held);
    expect(grid.column()).toEqual([...column]);
});

test('a paste after a cut whose row was deleted lands the text that was cut, and moves no cell', async () => {
    const grid = await mount(NAMES);
    await grid.pressCell(1, 0);
    const held = await clipboard(grid, 'cut');
    await grid.editLines('Edit', 'Delete', 'Row');
    await grid.pressCell(6, 0);
    await clipboard(grid, 'paste', held);
    expect(grid.column()).toEqual(['one', 'three', 'four', null, null, null, 'two', null, null]);
});

test('Enter types into the open cell where Undo of an inserted row moved it', async () => {
    const grid = await mount(NAMES);
    await grid.pressCell(1, 0);
    await grid.insertRow();
    await grid.pressCell(3, 0);
    await grid.type(CELL_EDITOR, 'mine');
    await grid.undo();
    expect(grid.context().editingCellPosition).toEqual([2, 0]);
    await grid.key(CELL_EDITOR, { key: 'Enter', keyCode: 13 });
    expect(grid.column().slice(0, 5)).toEqual(['one', 'two', 'mine', 'four', null]);
});

test('a text typed in a new row stays open and is typed nowhere once Undo takes the row back', async () => {
    const grid = await mount(NAMES);
    await grid.pressCell(1, 0);
    await grid.insertRow();
    await grid.type(CELL_EDITOR, 'mine');
    await grid.undo();
    await grid.key(CELL_EDITOR, { key: 'Enter', keyCode: 13 });
    expect(toastError.mock.calls).toEqual([
        ['The row or column you were typing in is gone. Copy your text, then clear the text or press Escape.'],
    ]);
    expect(grid.find(CELL_EDITOR).textContent).toBe('mine');
    expect(grid.column().slice(0, 5)).toEqual(['one', 'two', 'three', 'four', null]);
});
