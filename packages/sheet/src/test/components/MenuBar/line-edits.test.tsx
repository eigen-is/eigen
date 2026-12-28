import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import type { ReorderOp } from '@workspace/lib/sheets/ops';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, openSubmenu, rowLabel } from '@workspace/ui/test/menu-rows';
import type { SheetSpec } from '../../book';
import { listRule } from '../../state/factories/validations';
import { workers } from '../../workers';

installHappyDom();

const { act } = await import('react');
const { toast } = await import('sonner');
const { CELL_EDITOR, mountWorkbook } = await import('../mounted-workbook');
const { selectionTextOffsets, selectTextOffsets } = await import('../../../state/modules/cursor');
const { CELL_GONE } = await import('../../../state/notices');
const { moveCells } = await import('../../../state/writers/cells');
const { createFilter, sortRange } = await import('../../../state/writers/data');

const toastError = spyOn(toast, 'error');
afterAll(() => {
    toastError.mockRestore();
});
afterEach(() => {
    toastError.mockClear();
});

// B3 selected, whose rule takes only yes, a no or a formula.
async function mount(cells?: SheetSpec['cells'], merges?: string[]) {
    const rule: DataValidationRule = { ...listRule(['yes', 'no']), reject: 1 };
    const records: SheetSpec['records'] = { validation: { v: { ranges: [[2, 1, 2, 1]], order: 'a0', rule } } };
    const grid = await mountWorkbook([{ id: 's1', name: 'One', cells, merges, records }], () => null);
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

test.each<[string, (grid: Grid) => Promise<unknown>]>([
    ['another cell', (grid) => grid.pressCell(6, 0)],
    ['New sheet', (grid) => grid.send('button[aria-label="New sheet"]', 'click', {})],
])('a text a rule refuses keeps its caret after a click on %s', async (_, click) => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, 'maybe');
    const editor = grid.find(CELL_EDITOR);
    await act(async () => {
        selectTextOffsets(editor, 2, 2);
        document.dispatchEvent(new Event('selectionchange'));
        // The press takes the caret out of the editor, as in a browser.
        document.getSelection()?.removeAllRanges();
        editor.blur();
    });
    await click(grid);
    expect([document.activeElement === editor, selectionTextOffsets(editor)]).toEqual([true, { start: 2, end: 2 }]);
});

// B1:B3 selected with B3 open, holding 3, 1 and no, and a filter over them for the sorts of its menu.
async function mountSort() {
    const grid = await mount({ B1: 3, B2: 1, B3: 'no' });
    await grid.step((ctx) => {
        ctx.selections = [{ row: [0, 2], column: [1, 1], row_focus: 2, column_focus: 1 }];
    });
    return { ...grid, values: () => [0, 1, 2].map((row) => grid.book().sheet('s1')?.value(row, 1) ?? null) };
}
const clickButton = (label: string) =>
    act(async () => [...document.querySelectorAll('button')].find(({ textContent }) => textContent === label)?.click());
const fromCell = (row: string) => async (grid: Grid) => {
    await grid.send('.sheet-cell-table', 'contextmenu', { ...grid.at(2, 1), button: 2 });
    await clickRow(row);
};

const SORTS: [string, (grid: Grid) => Promise<void>, sorted: number[]][] = [
    ['Data › Sort range', fromMenuBar('Data', 'Sort range', 'Ascending'), [1, 2, 3]],
    ["Sort range in a cell's menu", fromCell('Sort range A → Z'), [1, 2, 3]],
    [
        'Custom sort',
        async (grid) => {
            await fromMenuBar('Data', 'Sort range', 'Custom sort')(grid);
            await clickButton('Sort');
        },
        [1, 2, 3],
    ],
    [
        "a sort in a filter's menu",
        async (grid) => {
            await grid.step((ctx, apply) => createFilter(ctx, apply));
            grid.batches.length = 0;
            await grid.step((ctx) => {
                ctx.filterContextMenu = { x: 0, y: 0, col: 1 };
            });
            await clickButton('Descending sort');
        },
        [3, 2, 1],
    ],
];

test.each(SORTS)('%s saves the text being typed, then moves it with its row', async (_, choose, sorted) => {
    const grid = await mountSort();
    await grid.type(CELL_EDITOR, '=1+1');
    await choose(grid);
    await grid.shown();
    expect([grid.values(), grid.context().editingCellPosition]).toEqual([sorted, []]);
});

test.each(SORTS)('%s sorts nothing while a rule refuses the text, which stays open to fix', async (_, choose) => {
    const grid = await mountSort();
    await grid.type(CELL_EDITOR, 'maybe');
    await choose(grid);
    expect([grid.batches, grid.context().editingCellPosition]).toEqual([[], [2, 1]]);
    expect(grid.find(CELL_EDITOR).textContent).toBe('maybe');
    // While that menu is open the grid takes no key, so an Enter would not save the text once it is fixed.
    expect(grid.context().filterContextMenu).toBeUndefined();
});

const LINKS: [string, (grid: Grid) => Promise<void>][] = [
    [
        'Insert › Link',
        async (grid) => {
            await grid.openMenu('Insert');
            await clickRow('Link');
        },
    ],
    ["Insert link in a cell's menu", fromCell('Insert link')],
];
const dialog = () => document.querySelector('[role="dialog"]');

test.each(LINKS)('%s saves the text being typed, and the link lands beside it', async (_, choose) => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, 'yes');
    workers.keep(true);
    await choose(grid);
    await type('Link address', 'https://eigen.is');
    await clickButton('Apply');
    await act(async () => workers.deliver());
    workers.keep(false);
    await grid.shown();
    const link = { type: 'webpage', address: 'https://eigen.is' } as const;
    expect(grid.book().sheet('s1')?.content(2, 1)).toEqual({ v: 'yes', link });
});

test.each(LINKS)('%s opens no dialog while a rule refuses the text, which stays open to fix', async (_, choose) => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, 'maybe');
    await choose(grid);
    expect([dialog(), grid.find(CELL_EDITOR).textContent]).toEqual([null, 'maybe']);
});

const NAMES = { A1: 'one', A2: 'two', A3: 'three', A4: 'four' };

// The keys of a cut and a paste, each with the clipboard event a browser fires after it.
async function clipboard(grid: Grid, type: 'cut' | 'paste', clipboardData = new DataTransfer()) {
    const key = { cut: 'x', paste: 'v' }[type];
    await grid.key(CELL_EDITOR, { key, code: `Key${key.toUpperCase()}`, ctrlKey: true });
    await act(async () => {
        const event = new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true });
        grid.find(CELL_EDITOR).dispatchEvent(event);
    });
    await grid.shown();
    return clipboardData;
}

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
        ['The cell you were typing in is gone. Copy your text, then clear it and press Enter, or press Escape.'],
    ]);
    expect(grid.find(CELL_EDITOR).textContent).toBe('mine');
    expect(grid.column().slice(0, 5)).toEqual(['one', 'two', 'three', 'four', null]);
});

// "two" lands on row 3 of the sorted names.
const SORTED: ReorderOp = { kind: 'reorder', sheet: 's1', rect: [0, 0, 3, 0], rows: true, order: [3, 0, 1, 2] };

test("Enter types into the open cell where someone else's sort took it, and undo gives back what it held", async () => {
    const grid = await mount(NAMES);
    await grid.pressCell(1, 0);
    await grid.type(CELL_EDITOR, 'mine');
    await grid.peers(SORTED);
    expect([grid.column().slice(0, 4), grid.find(CELL_EDITOR).textContent]).toEqual([
        ['four', 'one', 'two', 'three'],
        'mine',
    ]);
    // The editor is drawn at the selection.
    expect(grid.context().selections?.map(({ row }) => row)).toEqual([[2, 2]]);
    await grid.key(CELL_EDITOR, { key: 'Enter', keyCode: 13 });
    expect(grid.column().slice(0, 4)).toEqual(['four', 'one', 'mine', 'three']);
    expect(grid.context().selections?.map(({ row }) => row)).toEqual([[3, 3]]);
    await grid.undo();
    expect(grid.column().slice(0, 4)).toEqual(['four', 'one', 'two', 'three']);
});

test('Enter types into the open cell where Undo of an own sort took it', async () => {
    const grid = await mount(NAMES);
    await grid.step((ctx, _, derive) => sortRange(ctx, derive, [0, 0, 3, 0], [{ column: 0, ascending: true }]));
    await grid.shown();
    expect(grid.column().slice(0, 4)).toEqual(['four', 'one', 'three', 'two']);
    await grid.pressCell(3, 0);
    await grid.type(CELL_EDITOR, 'mine');
    await grid.undo();
    await grid.key(CELL_EDITOR, { key: 'Enter', keyCode: 13 });
    expect(grid.column().slice(0, 4)).toEqual(['one', 'mine', 'three', 'four']);
});

test('Enter types into the open merge where someone else moved it, whose editor covers the whole merge there', async () => {
    const grid = await mount({ B2: 'two' }, ['B2:C3']);
    await grid.pressCell(1, 1);
    await grid.type(CELL_EDITOR, 'mine');
    await grid.peers({ kind: 'move', sheet: 's1', from: [1, 1, 2, 2], toSheet: 's1', toRow: 5, toColumn: 0 });
    expect(grid.context().selections).toMatchObject([{ row: [5, 6], column: [0, 1], row_focus: 5, column_focus: 0 }]);
    await grid.key(CELL_EDITOR, { key: 'Enter', keyCode: 13 });
    expect(grid.book().sheet('s1')?.value(5, 0)).toBe('mine');
});

test('a text typed where the person just cut a block from stays there, and the block keeps its own', async () => {
    const grid = await mount(NAMES);
    workers.keep(true);
    await grid.step((ctx, apply) => moveCells(ctx, apply, 's1', [1, 0, 1, 0], 6, 0));
    await grid.pressCell(1, 0);
    await grid.type(CELL_EDITOR, 'mine');
    await act(async () => workers.deliver());
    workers.keep(false);
    await grid.shown();
    await grid.key(CELL_EDITOR, { key: 'Enter', keyCode: 13 });
    expect(grid.column()).toEqual(['one', 'mine', 'three', 'four', null, null, 'two', null, null]);
});

test('Enter types nothing over cells someone else pasted on the open one, and Escape gives the grid back', async () => {
    const grid = await mount(NAMES);
    await grid.pressCell(1, 0);
    await grid.type(CELL_EDITOR, 'mine');
    await grid.peers({ kind: 'move', sheet: 's1', from: [3, 0, 3, 0], toSheet: 's1', toRow: 1, toColumn: 0 });
    await grid.key(CELL_EDITOR, { key: 'Enter', keyCode: 13 });
    expect(toastError.mock.calls).toEqual([[CELL_GONE]]);
    expect(grid.find(CELL_EDITOR).textContent).toBe('mine');
    expect(grid.column().slice(0, 4)).toEqual(['one', 'four', 'three', null]);
    await grid.key(CELL_EDITOR, { key: 'Escape', keyCode: 27 });
    await grid.type(CELL_EDITOR, 'next');
    await grid.key(CELL_EDITOR, { key: 'Enter', keyCode: 13 });
    expect(grid.column().slice(0, 4)).toEqual(['one', 'next', 'three', null]);
});
