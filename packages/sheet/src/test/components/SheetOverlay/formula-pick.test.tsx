import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act } = await import('react');
const { CELL_EDITOR, EDITORS, FORMULA_BAR, mountWorkbook } = await import('../mounted-workbook');
const { functionCallHtml, openCellEditor, selectionText } = await import('../../../state');
const { selectionTextOffsets, selectTextOffsets } = await import('../../../state/modules/cursor');

const CELLS = '.sheet-cell-table';

// D5 open with `=` typed into the editor at the selector.
async function composing(selector: string, merges: string[] = []) {
    const grid = await mountWorkbook([{ id: 's1', name: 'One', merges }], () => null);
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

test.each<[string, [number, number], [number, number], string]>([
    ['on one merge names its first cell', [1, 1], [2, 2], '=B2'],
    ['from a merge names the whole range', [1, 1], [6, 4], '=B2:E7'],
    ['back to a merge names the whole range', [6, 4], [1, 1], '=B2:E7'],
    ['over a merge names the whole range', [0, 0], [2, 2], '=A1:C3'],
])('a range dragged %s', async (_, from, to, formula) => {
    const grid = await composing(CELL_EDITOR, ['B2:C3']);
    await grid.dragCells(from, to);
    expect(grid.text()).toBe(formula);
});

test.each([
    ['row', '.sheet-row-header', '=2:4'],
    ['column', '.sheet-col-header', '=B:D'],
])('a drag over the %s headers picks whole lines', async (axis, header, formula) => {
    const grid = await composing(CELL_EDITOR);
    const line = (at: number) => ({ ...grid.at(at, at), [axis === 'row' ? 'clientX' : 'clientY']: -5 });
    await grid.send(header, 'mousedown', line(1));
    await grid.send(header, 'mousemove', line(3));
    await grid.send(header, 'mouseup', line(3));
    expect(grid.text()).toBe(formula);
});

describe.each(EDITORS)('a formula typed in the %s', (_, selector) => {
    test('takes the cell of a second click in place of the first, and stays open', async () => {
        const grid = await composing(selector);
        await grid.pressCell(5, 1);
        await grid.pressCell(6, 1);
        expect(grid.text()).toBe('=B7');
        // The next key goes on behind the reference.
        expect(selectionTextOffsets(grid.find(selector))).toEqual({ start: 3, end: 3 });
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

    test.each(['ctrlKey', 'metaKey'])('adds a second cell pressed with the %s down', async (modifier) => {
        const grid = await composing(selector);
        await grid.pressCell(0, 0);
        await grid.pressCell(2, 2, { [modifier]: true });
        expect(grid.text()).toBe('=A1,C3');
    });

    test('adds no comma after an operator on a press with ⌘ down', async () => {
        const grid = await composing(selector);
        await grid.type(selector, '=A1+');
        await grid.pressCell(1, 1, { metaKey: true });
        expect(grid.text()).toBe('=A1+B2');
    });

    test('is saved by a press while one of its references is selected', async () => {
        const grid = await composing(selector);
        await grid.type(selector, '=A1');
        await act(async () => selectTextOffsets(grid.find(selector), 1, 3));
        await grid.pressCell(2, 2);
        expect(grid.book().sheet('s1')?.formula(4, 3)).toBe('=A1');
    });

    test('takes a range dragged from the edge of its own cell, and moves no cells', async () => {
        const grid = await composing(selector);
        const edge = { ...grid.at(4, 3), clientY: 81 };
        const band = grid.container.querySelector('.sheet-cs-draghandle-top');
        await grid.send(band ?? CELLS, 'mousedown', edge);
        await grid.send(CELLS, 'mousemove', grid.at(6, 4));
        await grid.send(CELLS, 'mouseup', grid.at(6, 4));
        expect(grid.text()).toBe('=D5:E7');
        expect(grid.batches).toEqual([]);
    });

    test('that becomes a text takes no more presses, so the next one stores it and selects a cell', async () => {
        const grid = await composing(selector);
        await grid.pressCell(0, 0);
        await grid.type(selector, 'hello');
        await grid.pressCell(2, 2);
        expect(grid.book().sheet('s1')?.value(4, 3)).toBe('hello');
        expect(selectionText(grid.context(), 's1', true)).toBe('C3');
    });

    test('takes nothing on a Shift press after a pick in the formula before it', async () => {
        const grid = await composing(selector);
        await grid.pressCell(0, 0);
        await grid.key(selector, { key: 'Escape', keyCode: 27 });
        await grid.pressCell(5, 3);
        await grid.type(selector, '=');
        await grid.pressCell(2, 2, { shiftKey: true });
        expect(grid.text()).toBe('=');
    });

    test('that Insert function replaces lets go of its pick and its boxes', async () => {
        const grid = await composing(selector);
        await grid.type(selector, '=B2+');
        await grid.pressCell(0, 0);
        await grid.step((ctx) => openCellEditor(ctx, 4, 3, { html: functionCallHtml('SUM'), caret: 5 }));
        expect([grid.context().formulaRangeHighlight.length, grid.context().formulaRangeSelect]).toEqual([
            0,
            undefined,
        ]);
        await grid.pressCell(2, 2, { shiftKey: true });
        expect(grid.text()).toBe('=SUM(');
    });
});
