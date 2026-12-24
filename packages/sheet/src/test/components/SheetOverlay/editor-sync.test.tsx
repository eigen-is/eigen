import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act } = await import('react');
const { mountWorkbook } = await import('../mounted-workbook');

const CELL_EDITOR = '#sheet-rich-text-editor';
const FORMULA_BAR = '#sheet-functionbox-cell';
const EDITORS = [
    ['cell editor', CELL_EDITOR],
    ['formula bar', FORMULA_BAR],
];

// happy-dom keeps a selection in an unmounted editor, where the next test's grid would still read it.
afterEach(() => document.getSelection()?.removeAllRanges());

// D5 selected, and F8 holds 8.
async function mount() {
    const grid = await mountWorkbook([{ id: 's1', name: 'One', cells: { F8: 8 } }], () => null);
    await grid.pressCell(4, 3);
    const text = (selector: string) => grid.find(selector).textContent;
    const enter = (selector: string) =>
        act(async () => {
            const init = { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true };
            grid.find(selector).dispatchEvent(new KeyboardEvent('keydown', init));
        });
    return { ...grid, text, enter };
}

test('the formula bar shows the cell pressed after a text was typed in another', async () => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, 'hello');
    await grid.pressCell(7, 5);
    expect(grid.book().sheet('s1')?.value(4, 3)).toBe('hello');
    expect(grid.text(FORMULA_BAR)).toBe('8');
});

test('the formula bar follows a text typed again in the next cell', async () => {
    const grid = await mount();
    await grid.type(CELL_EDITOR, '5');
    await grid.enter(CELL_EDITOR);
    await grid.type(CELL_EDITOR, '5');
    expect(grid.text(FORMULA_BAR)).toBe('5');
});

test.each(EDITORS)('a function picked from the list in the %s is stored whole', async (_, selector) => {
    const grid = await mount();
    await grid.type(selector, '=PI');
    await grid.enter(selector);
    expect([grid.text(CELL_EDITOR), grid.text(FORMULA_BAR)]).toEqual(['=PI(', '=PI(']);
    await grid.enter(selector);
    expect(grid.book().sheet('s1')?.formula(4, 3)).toBe('=PI(');
});

test.each(EDITORS)('a function picked from the list in the %s takes the cell pressed next', async (_, selector) => {
    const grid = await mount();
    await grid.type(selector, '=SUM(A1,SUM');
    await grid.enter(selector);
    await grid.pressCell(7, 5);
    expect([grid.text(CELL_EDITOR), grid.text(FORMULA_BAR)]).toEqual(['=SUM(A1,SUM(F8', '=SUM(A1,SUM(F8']);
});

test.each(EDITORS)("a press on the function's hint leaves the focus in the %s", async (_, selector) => {
    const grid = await mount();
    await grid.type(selector, '=SUM(');
    const hint = document.querySelector('[data-slot="popover-content"]');
    if (!hint) throw new Error('no hint');
    await grid.send(hint, 'mousedown', {});
    expect(`#${document.activeElement?.id}`).toBe(selector);
});
