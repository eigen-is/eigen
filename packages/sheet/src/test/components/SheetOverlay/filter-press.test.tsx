// A press on a filter's button in the grid while a filter menu is open. Radix takes the pointerdown for a press outside
// the open menu and closes it only on the click, after the grid's mousedown has opened a menu of its own.

import { afterEach, expect, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { nextTask } from '@workspace/ui/test/pointer-press';

installHappyDom();

const { act } = await import('react');
const { CELL_EDITOR, mountWorkbook } = await import('../mounted-workbook');
const { selectionTextOffsets } = await import('../../../state/modules/cursor');

let unmount = async () => {};
afterEach(async () => {
    await unmount();
});

// Two columns under one filter, with their buttons in row 1, and a cell below to type in.
async function mount() {
    const cells = { A1: 'Fruit', B1: 'Color', A2: 'apple', B2: 'red', A3: 'pear', B3: 'green' };
    const grid = await mountWorkbook(
        [{ id: 's1', name: 'One', cells, records: { filter: { f: { rect: [0, 0, 2, 1] } } } }],
        () => null,
    );
    unmount = grid.unmount;
    // A whole left click on a column's filter button, in the browser's order.
    const pressFilter = async (column: number) => {
        const items = grid.context().filterOptions?.items;
        const button = present(
            items?.find(({ col }) => col === column),
            `a filter button on column ${column}`,
        );
        const at = { clientX: button.left + 5, clientY: button.top + 5, button: 0 };
        const cellsArea = grid.find('.sheet-cell-table');
        const pointer = (type: string) =>
            act(async () => {
                cellsArea.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, ...at }));
            });
        await pointer('pointerdown');
        await grid.send(cellsArea, 'mousedown', at);
        await pointer('pointerup');
        await grid.send(cellsArea, 'mouseup', at);
        await grid.send(cellsArea, 'click', at);
        await nextTask();
    };
    const values = () =>
        [...document.querySelectorAll('[data-slot="popover-content"] label')].map(({ textContent }) => textContent);
    return { ...grid, pressFilter, values };
}

test("a press on another filter's button opens its menu, and one on the open menu's button closes it", async () => {
    const grid = await mount();
    await grid.pressFilter(0);
    expect(grid.values()).toEqual(['apple(1)', 'pear(1)']);
    await grid.pressFilter(1);
    expect(grid.values()).toEqual(['red(1)', 'green(1)']);
    expect(document.activeElement?.closest('[data-slot="popover-content"]') === null).toBe(false);
    await grid.pressFilter(1);
    expect(grid.values()).toEqual([]);
    expect(document.activeElement?.id).toBe('sheet-rich-text-editor');
});

test('the menu opened again on its column reads the cells of now', async () => {
    const grid = await mount();
    await grid.pressFilter(0);
    await grid.pressFilter(0);
    await grid.peers({ kind: 'input', sheet: 's1', cells: [[1, 0, { v: 'fig' }]] });
    await grid.pressFilter(0);
    expect(grid.values()).toEqual(['fig(1)', 'pear(1)']);
});

test('a text being typed stays open from one filter menu to the next, and gets its caret back', async () => {
    const grid = await mount();
    await grid.pressCell(5, 3);
    await grid.type(CELL_EDITOR, 'mine');
    await grid.pressFilter(0);
    await grid.pressFilter(1);
    expect([grid.values(), grid.context().editingCellPosition]).toEqual([
        ['red(1)', 'green(1)'],
        [5, 3],
    ]);
    await grid.pressFilter(1);
    const editor = grid.find(CELL_EDITOR);
    expect([document.activeElement === editor, editor.textContent, grid.batches]).toEqual([true, 'mine', []]);
    expect(selectionTextOffsets(editor)).toEqual({ start: 4, end: 4 });
});
