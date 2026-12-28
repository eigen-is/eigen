import { expect, test } from 'bun:test';
import { SHEET_DEFAULT_COL_WIDTH } from '@workspace/lib/sheets';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { listRule, tickBox } from '../../state/factories/validations';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { mountWorkbook } = await import('../mounted-workbook');
const { usePickingRange } = await import('../../../hooks/usePickingRange');
const { cellGlyphAt, getFilterButtonAtPosition, selectionText } = await import('../../../state');
type SheetSpec = import('../../book').SheetSpec;

const TICK_RULE = tickBox();
const LIST_RULE = listRule(['Red', 'Green']);

// A1 a tick box, B1 a list, C1 a link, D1 a filter's button over its column, A3 text.
const SHEET: SheetSpec = {
    id: 's1',
    name: 'One',
    cells: {
        A1: false,
        B1: 'Red',
        C1: { v: 'Eigen', link: { type: 'webpage', address: 'https://eigen.is' } },
        D1: 'Head',
        D2: 'x',
        A3: 'text',
    },
    records: {
        validation: {
            v1: { ranges: [[0, 0, 0, 0]], order: 'a0', rule: TICK_RULE },
            v2: { ranges: [[0, 1, 0, 1]], order: 'a1', rule: LIST_RULE },
        },
        filter: { f1: { rect: [0, 3, 1, 3] } },
    },
};

let setPicking: (picking: boolean) => void = () => {};
function Picker({ first }: { first: boolean }) {
    const [picking, set] = useState(first);
    setPicking = set;
    usePickingRange({ picking, several: false, onPick: () => {} });
    return createElement('input', { 'aria-label': 'Range' });
}

// Compared here, as a failed toBe on elements prints the whole document.
const focused = (element: Element | null) => document.activeElement === element;

async function mount(picking = true) {
    const grid = await mountWorkbook([SHEET], () => createElement(Picker, { first: picking }));
    const field = grid.find('input[aria-label="Range"]');
    await act(async () => field.focus());
    const selected = () => selectionText(grid.context(), 's1', true);
    return { ...grid, field, selected };
}

// A point on what the row 1 cell of a column paints to press, such as its tick box.
const glyph = (grid: Awaited<ReturnType<typeof mount>>, column: number) => {
    const ctx = grid.context();
    for (let y = 1; y < 19; y += 1) {
        for (let x = column * SHEET_DEFAULT_COL_WIDTH + 2; x < (column + 1) * SHEET_DEFAULT_COL_WIDTH - 2; x += 1) {
            if (cellGlyphAt(ctx, x, y) || getFilterButtonAtPosition(ctx, x, y)) return { clientX: x, clientY: y };
        }
    }
    throw new Error(`nothing to press in column ${column}`);
};

test('a press on a cell outside a pick takes the focus to the grid', async () => {
    const grid = await mount(false);
    await grid.pressCell(2, 1);
    expect(document.activeElement?.id).toBe('sheet-rich-text-editor');
});

test.each([
    [0, 'A1', 'a tick box'],
    [1, 'B1', 'a list chevron'],
    [3, 'D1', 'a filter button'],
])('a press in column %d on what %s paints, %s, only selects the cell', async (column, cell) => {
    const grid = await mount();
    await grid.pressCell(4, 4);
    await grid.pressCell(0, column, glyph(grid, column));
    expect(grid.selected()).toBe(cell);
    expect(focused(grid.field)).toBe(true);
    expect(grid.batches).toEqual([]);
    expect(grid.context().validationListOpen).toBe(false);
    expect(grid.context().filterContextMenu).toBeUndefined();
});

test('a press on a link leaves no card, also once the pick ends', async () => {
    const grid = await mount(false);
    const cards = () => document.querySelectorAll('button[aria-label="Edit link"]').length;
    const hover = () => grid.send('.sheet-cell-table', 'mousemove', grid.at(0, 2));
    await hover();
    expect(cards()).toBe(1);
    await act(async () => setPicking(true));
    await grid.pressCell(0, 2);
    await hover();
    expect(grid.selected()).toBe('C1');
    expect(cards()).toBe(0);
    await act(async () => setPicking(false));
    expect(cards()).toBe(0);
    // The pick is over: the pointer opens the card again.
    await hover();
    expect(cards()).toBe(1);
});

test('a double click opens no editor', async () => {
    const grid = await mount();
    await grid.pressCell(2, 0);
    await grid.send('.sheet-cell-table', 'dblclick', grid.at(2, 0));
    expect(grid.context().editingCellPosition).toEqual([]);
    expect(focused(grid.field)).toBe(true);
});

test('a header press selects its line, and the corner the sheet', async () => {
    const grid = await mount();
    await grid.pressColumn(1);
    expect(grid.selected()).toBe('B:B');
    await grid.pressRow(1);
    expect(grid.selected()).toBe('2:2');
    const corner = await grid.send('.sheet-left-top', 'mousedown', {});
    expect(corner.defaultPrevented).toBe(true);
    expect(focused(grid.field)).toBe(true);
});

test('a drag selects a range, and a Cmd-click adds one', async () => {
    const grid = await mount();
    await grid.dragCells([1, 1], [4, 2]);
    expect(grid.selected()).toBe('B2:C5');
    await grid.pressCell(6, 0, { metaKey: true });
    expect(grid.selected()).toBe('B2:C5, A7');
    expect(focused(grid.field)).toBe(true);
});

test('a right press selects the cell and opens no menu', async () => {
    const grid = await mount();
    const down = await grid.send('.sheet-cell-table', 'mousedown', { ...grid.at(3, 1), button: 2 });
    const menu = await grid.send('.sheet-cell-table', 'contextmenu', { ...grid.at(3, 1), button: 2 });
    expect(down.defaultPrevented).toBe(true);
    expect(menu.defaultPrevented).toBe(true);
    expect(grid.selected()).toBe('B4');
    expect(document.querySelector('[role="menu"]')).toBeNull();
});

test('the selection, the headers and the freeze bars offer nothing to drag', async () => {
    const grid = await mount();
    expect(grid.container.querySelectorAll('.sheet-cs-fillhandle, .sheet-cs-draghandle')).toHaveLength(0);
    expect(grid.container.querySelectorAll('.sheet-cols-change-size, .sheet-rows-change-size')).toHaveLength(0);
    expect(grid.find('.sheet-cols-freeze-handle').style.pointerEvents).toBe('none');
    expect(grid.find('.sheet-rows-freeze-handle').style.pointerEvents).toBe('none');
});

test('the format painter paints nothing on a pick', async () => {
    const grid = await mount();
    await grid.step((ctx) => {
        ctx.painterSource = { sheetId: 's1', range: { row: [2, 2], column: [0, 0] } };
    });
    await grid.pressCell(4, 1);
    expect(grid.batches).toEqual([]);
});

// The grid can still hold the focus during a pick, as after a press on a sheet tab.
test.each([
    ['a letter', { key: 'a', keyCode: 65 }],
    ['Delete', { key: 'Delete', keyCode: 46 }],
    ['Enter', { key: 'Enter', keyCode: 13 }],
])('%s on the grid edits nothing, while an arrow still moves the selection', async (_, init) => {
    const grid = await mount();
    await grid.pressCell(2, 0);
    const input = grid.find('#sheet-rich-text-editor');
    await act(async () => input.focus());
    const key = (keys: KeyboardEventInit) =>
        act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...keys }));
        });
    await key(init);
    expect(grid.batches).toEqual([]);
    expect(grid.context().editingCellPosition).toEqual([]);
    expect(grid.selected()).toBe('A3');
    await key({ key: 'ArrowDown', keyCode: 40 });
    expect(grid.selected()).toBe('A4');
});

test.each([
    ['a letter', { key: 'a', keyCode: 65 }, true],
    ['⌘R', { key: 'r', keyCode: 82, metaKey: true }, false],
    ['Ctrl+R', { key: 'r', keyCode: 82, ctrlKey: true }, false],
])('during a pick the grid keeps %s from the browser only when it types', async (_, init, kept) => {
    const grid = await mount();
    const key = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    await act(async () => {
        grid.find('#sheet-rich-text-editor').dispatchEvent(key);
    });
    expect(key.defaultPrevented).toBe(kept);
});

test('a paste on the grid writes no cells during a pick, and does after it', async () => {
    const written = async (picking: boolean) => {
        const grid = await mount(picking);
        await grid.pressCell(2, 1);
        await act(async () => grid.find('#sheet-rich-text-editor').focus());
        const event = new Event('paste', { bubbles: true, cancelable: true });
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', 'pasted');
        Object.defineProperty(event, 'clipboardData', { value: clipboardData });
        await act(async () => {
            grid.find('#sheet-rich-text-editor').dispatchEvent(event);
        });
        const value = grid.book().sheet('s1')?.value(2, 1);
        await grid.unmount();
        return value;
    };
    expect(await written(false)).toBe('pasted');
    expect(await written(true)).toBeNull();
});
