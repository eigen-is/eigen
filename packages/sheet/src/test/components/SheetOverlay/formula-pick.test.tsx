import { afterEach, describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { mountWorkbook } = await import('../mounted-workbook');

const CELL_EDITOR = '#sheet-rich-text-editor';
const FORMULA_BAR = '#sheet-functionbox-cell';

// happy-dom keeps a selection in an unmounted editor, where the next test's grid would still read it.
afterEach(() => document.getSelection()?.removeAllRanges());

// D5 open with `=` typed into the editor at the selector.
async function composing(selector: string) {
    const grid = await mountWorkbook([{ id: 's1', name: 'One' }], () => null);
    await grid.pressCell(4, 3);
    await grid.type(selector, '=');
    const text = () => grid.find(selector).textContent;
    const focused = () => `#${document.activeElement?.id}`;
    return { ...grid, text, focused };
}

test('a formula typed in the formula bar takes the whole range of a drag over the cells', async () => {
    const grid = await composing(FORMULA_BAR);
    await grid.dragCells([0, 0], [2, 2]);
    expect(grid.text()).toBe('=A1:C3');
    expect(grid.focused()).toBe(FORMULA_BAR);
});

describe.each([
    ['cell editor', CELL_EDITOR],
    ['formula bar', FORMULA_BAR],
])('a formula typed in the %s', (_, selector) => {
    test('takes the cell of a second click in place of the first, and stays open', async () => {
        const grid = await composing(selector);
        await grid.pressCell(5, 1);
        await grid.pressCell(6, 1);
        expect(grid.text()).toBe('=B7');
        expect(grid.context().editingCellPosition).toEqual([4, 3]);
        expect(grid.batches).toEqual([]);
    });

    test('keeps its focus and its text on a Shift press with no reference picked yet', async () => {
        const grid = await composing(selector);
        await grid.pressCell(1, 1, { shiftKey: true });
        expect(grid.text()).toBe('=');
        expect(grid.focused()).toBe(selector);
        await grid.pressCell(1, 1);
        expect(grid.text()).toBe('=B2');
    });
});
