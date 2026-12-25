import { expect, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, openSubmenu } from '@workspace/ui/test/menu-rows';
import type { SheetSpec } from '../../book';
import { listRule } from '../../state/factories/validations';

installHappyDom();

const { act } = await import('react');
const { CELL_EDITOR, mountWorkbook } = await import('../mounted-workbook');

// B3 selected, whose rule takes only yes, a no or a formula.
async function mount() {
    const rule: DataValidationRule = { ...listRule(['yes', 'no']), reject: 1 };
    const records: SheetSpec['records'] = { validation: { v: { ranges: [[2, 1, 2, 1]], order: 'a0', rule } } };
    const grid = await mountWorkbook([{ id: 's1', name: 'One', records }], () => null);
    await grid.pressCell(2, 1);
    const openMenu = async (label: string) => {
        const menu = [...grid.container.querySelectorAll('button[aria-haspopup="menu"]')].find(
            (button) => button.textContent === label,
        );
        await act(async () => {
            menu?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        });
    };
    return { ...grid, openMenu };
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
});
