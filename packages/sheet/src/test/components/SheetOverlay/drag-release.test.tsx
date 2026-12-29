import { expect, spyOn, test } from 'bun:test';
import { SHEET_DEFAULT_COL_WIDTH, SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { CELL_EDITOR, EDITORS, lines, mountWorkbook } = await import('../mounted-workbook');
const { CellRangeDialog } = await import('../../../components/CellRangeDialog');
const { useDialog } = await import('../../../hooks/useDialog');
const { handleFormatPainter, selectionText } = await import('../../../state');
const { changeSheet } = await import('../../../state/view');
const { selectionTextOffsets, selectTextOffsets } = await import('../../../state/modules/cursor');
type Op = import('@workspace/lib/sheets/ops').Op;

const CELLS = '.sheet-cell-table';

function PickButton() {
    const { showNonModalDialog } = useDialog();
    const picker = createElement(CellRangeDialog, { value: '', onConfirm: () => {}, onCancel: () => {} });
    return createElement('button', { id: 'pick', onClick: () => showNonModalDialog(picker, { onEscape: () => {} }) });
}

const SHEETS = [
    { id: 's1', name: 'One', cells: { D5: 'text' } },
    { id: 's2', name: 'Two' },
];
const mount = () => mountWorkbook(SHEETS, () => createElement(PickButton));
type Grid = Awaited<ReturnType<typeof mount>>;

async function mountEditing(text: 'text' | '=') {
    const grid = await mount();
    const editor = grid.find(CELL_EDITOR);
    await grid.pressCell(4, 3);
    await grid.send(CELLS, 'dblclick', grid.at(4, 3));
    await act(async () => editor.focus());
    if (text === '=') await grid.type(CELL_EDITOR, text);
    return { ...grid, editor };
}

// Presses at one point, moves to the other and releases there over `target`.
async function drag(grid: Grid, handle: string, from: MouseEventInit, to: MouseEventInit, target: string | Element) {
    await grid.send(handle, 'mousedown', from);
    await grid.send(CELLS, 'mousemove', to);
    await grid.send(target, 'mouseup', to);
}

const ROW_EDGE = { clientX: -5, clientY: 39 };
const COLUMN_EDGE = { clientX: 99, clientY: -5 };
// Released in D5, 50 px under the edge of row 2 and 231 px past the edge of column A.
const ROW_SIZED: Op[] = [{ kind: 'format', sheet: 's1', lines: 'rows', spans: [[1, 1]], set: { size: 70, custom: 1 } }];
const COLUMN_SIZED: Op[] = [
    { kind: 'format', sheet: 's1', lines: 'columns', spans: [[0, 0]], set: { size: 331, custom: 1 } },
];
const FROZEN: Op[] = [{ kind: 'record', sheet: 's1', type: 'sheet', id: 's1', set: { frozenRows: 4 } }];

test.each([
    ['a row resize', 'text', '.sheet-rows-change-size', ROW_EDGE, [ROW_SIZED], 'text'],
    ['a column resize', 'text', '.sheet-cols-change-size', COLUMN_EDGE, [COLUMN_SIZED], 'text'],
    ['a freeze', 'text', '.sheet-rows-freeze-handle', { clientX: -5, clientY: 1 }, [FROZEN], 'text'],
    ['a range picked into a formula', '=', CELLS, { clientX: 30, clientY: 9 }, [], '=A1:D5'],
] as const)('%s released over the open editor ends there', async (_, text, handle, from, written, shown) => {
    const grid = await mountEditing(text);
    await drag(grid, handle, from, grid.at(4, 3), CELL_EDITOR);
    await grid.send(CELLS, 'mousemove', grid.at(7, 5));
    await grid.send(CELLS, 'mouseup', grid.at(7, 5));
    expect(grid.batches).toEqual([...written]);
    expect(grid.editor.textContent).toBe(shown);
});

test('a column resize after a row resize released over the open editor writes only its own size', async () => {
    const grid = await mountEditing('text');
    await drag(grid, '.sheet-rows-change-size', ROW_EDGE, grid.at(4, 3), CELL_EDITOR);
    await drag(grid, '.sheet-cols-change-size', COLUMN_EDGE, grid.at(4, 3), CELLS);
    expect(grid.batches).toEqual([ROW_SIZED, COLUMN_SIZED]);
});

test('a cell drag released over the range picker ends there', async () => {
    const grid = await mount();
    await act(async () => grid.find('#pick').click());
    const picker = document.querySelector('[role="dialog"]');
    if (!picker) throw new Error('no range picker');
    await drag(grid, CELLS, grid.at(1, 1), grid.at(4, 2), picker);
    await grid.send(CELLS, 'mousemove', grid.at(7, 5));
    expect(selectionText(grid.context(), 's1', true)).toBe('B2:C5');
});

// WebKit sends the last move and the release before the frame that would land the move.
test.each([
    ['selection', 'text', (grid: Grid) => selectionText(grid.context(), 's1', true), 'B2:C5'],
    ['pick', '=', (grid: Grid) => grid.find(CELL_EDITOR).textContent, '=B2:C5'],
] as const)('a %s released before the frame of the last move ends where the mouse is', async (_, text, read, held) => {
    const grid = await mountEditing(text);
    await grid.send(CELLS, 'mousedown', grid.at(1, 1));
    const frame = spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1);
    act(() => {
        for (const type of ['mousemove', 'mouseup']) {
            grid.find(CELLS).dispatchEvent(new MouseEvent(type, { bubbles: true, buttons: 1, ...grid.at(4, 2) }));
        }
    });
    frame.mockRestore();
    expect(read(grid)).toBe(held);
});

// A tap sends its move, its press and its release in one frame, and a drag this close to the edge scrolls the grid.
test('a tap at the edge of the grid selects one cell and scrolls nothing', async () => {
    const grid = await mount();
    const frame = spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1);
    for (const type of ['mousemove', 'mousedown', 'mouseup']) {
        act(() => {
            grid.find(CELLS).dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 895, clientY: 109 }));
        });
    }
    frame.mockRestore();
    expect([selectionText(grid.context(), 's1', true), grid.find('.sheet-cell-area').scrollLeft]).toEqual(['I6', 0]);
});

// D5 holds text and is selected; the drop would move, fill or size what a peer's row brings under the drag.
test.each([
    ['a move of cells', '.sheet-cs-draghandle', (grid: Grid) => grid.at(4, 3), '.sheet-cell-selected-move'],
    ['a fill', '.sheet-cs-fillhandle', (grid: Grid) => grid.at(4, 3), '.sheet-cell-selected-extend'],
    ['a row resize', '.sheet-rows-change-size', () => ROW_EDGE, '.sheet-change-size-line'],
    ['a column resize', '.sheet-cols-change-size', () => COLUMN_EDGE, '.sheet-change-size-line'],
] as const)(
    "%s ends when a peer's row moves the cells, and its release writes nothing",
    async (_, handle, from, box) => {
        const grid = await mount();
        await grid.pressCell(4, 3);
        const shown = () => !grid.find(box).hidden && grid.find(box).style.display !== 'none';
        await grid.send(handle, 'mousedown', from(grid));
        await grid.send(CELLS, 'mousemove', grid.at(7, 5));
        expect(shown()).toBe(true);
        await grid.peers(lines(true, false, 4));
        await grid.send(CELLS, 'mousemove', grid.at(8, 5));
        await grid.send(CELLS, 'mouseup', grid.at(8, 5));
        expect([grid.batches, shown(), grid.context().dragging]).toEqual([[], false, false]);
        // The next one works as ever.
        await drag(grid, handle, from(grid), grid.at(7, 5), CELLS);
        expect(grid.batches.length).toBe(1);
    },
);

// The grid shows the next sheet then, whose cells no one pressed.
test.each([
    ['a move of cells', '.sheet-cs-draghandle', (grid: Grid) => grid.at(4, 3)],
    ['a fill', '.sheet-cs-fillhandle', (grid: Grid) => grid.at(4, 3)],
    ['a row resize', '.sheet-rows-change-size', () => ROW_EDGE],
    ['a column resize', '.sheet-cols-change-size', () => COLUMN_EDGE],
    ['a freeze of rows', '.sheet-rows-freeze-handle', () => ({ clientX: -5, clientY: 1 })],
    ['a freeze of columns', '.sheet-cols-freeze-handle', () => ({ clientX: 1, clientY: -5 })],
] as const)('%s ends when a peer deletes the sheet, and its release writes nothing', async (_, handle, from) => {
    const grid = await mount();
    await grid.step((ctx) => changeSheet(ctx, 's2'));
    await grid.pressCell(4, 3);
    await grid.step((ctx) => changeSheet(ctx, 's1'));
    await grid.pressCell(4, 3);
    const { left, top } = grid.find(handle).style;
    await grid.send(handle, 'mousedown', from(grid));
    await grid.send(CELLS, 'mousemove', grid.at(7, 5));
    await grid.peers({ kind: 'sheet', delete: ['s1'] });
    await grid.send(CELLS, 'mousemove', grid.at(8, 5));
    await grid.send(CELLS, 'mouseup', grid.at(8, 5));
    expect([grid.context().currentSheetId, grid.batches]).toEqual(['s2', []]);
    if (handle.includes('freeze')) {
        expect([grid.find(handle).style.left, grid.find(handle).style.top]).toEqual([left, top]);
    }
    await drag(grid, handle, from(grid), grid.at(7, 5), CELLS);
    expect(grid.batches.length).toBe(1);
});

test("a press on the selection's border that a peer's row ends leaves no preview, and the next drag moves", async () => {
    const grid = await mount();
    await grid.pressCell(4, 3);
    await grid.send('.sheet-cs-draghandle', 'mousedown', grid.at(4, 3));
    await grid.peers(lines(true, true, 0));
    await grid.send(CELLS, 'mouseup', grid.at(4, 3));
    expect(grid.find('.sheet-cell-selected-move').style.display).toBe('none');
    await drag(grid, '.sheet-cs-draghandle', grid.at(5, 3), grid.at(7, 5), CELLS);
    expect(grid.batches).toEqual([
        [{ kind: 'move', sheet: 's1', from: [5, 3, 5, 3], toSheet: 's1', toRow: 7, toColumn: 5 }],
    ]);
});

// Both handles hang over the cells beside D5, so a press on its corner lies in E6.
const CORNER = { clientX: 4 * SHEET_DEFAULT_COL_WIDTH + 1, clientY: 5 * SHEET_DEFAULT_ROW_HEIGHT + 1 };

test.each([
    ['fill handle', '.sheet-cs-fillhandle', 'D5:D6'],
    ['border', '.sheet-cs-draghandle', 'D6'],
])('a click on the %s writes nothing, and a drag of it to the next row does', async (_, handle, after) => {
    const grid = await mount();
    await grid.pressCell(4, 3);
    const nudged = { clientX: CORNER.clientX + 2, clientY: CORNER.clientY + 3 };
    await drag(grid, handle, CORNER, nudged, CELLS);
    expect([grid.batches, selectionText(grid.context(), 's1', true)]).toEqual([[], 'D5']);
    await drag(grid, handle, CORNER, grid.at(5, 3), CELLS);
    expect([grid.batches.length, selectionText(grid.context(), 's1', true)]).toEqual([1, after]);
});

test.each(['.sheet-cs-draghandle', '.sheet-cs-fillhandle'])('a right press on %s drags nothing', async (handle) => {
    const grid = await mount();
    await grid.pressCell(4, 3);
    await grid.send(handle, 'mousedown', { ...grid.at(4, 3), button: 2 });
    await grid.send(CELLS, 'mousemove', { ...grid.at(7, 5), button: 2 });
    await grid.send(CELLS, 'mouseup', { ...grid.at(7, 5), button: 2 });
    expect([grid.batches, selectionText(grid.context(), 's1', true)]).toEqual([[], 'D5']);
});

test.each([
    ['row', '.sheet-row-header', { clientX: -5, clientY: 29 }],
    ['column', '.sheet-col-header', { clientX: 130, clientY: -5 }],
])('a right click on a %s header paints no format, and leaves the painter on', async (_, header, at) => {
    const grid = await mount();
    await grid.pressCell(4, 3);
    await grid.step(handleFormatPainter);
    for (const type of ['mousedown', 'mouseup']) await grid.send(header, type, { ...at, button: 2 });
    expect([grid.batches, grid.context().painterSource?.sheetId]).toEqual([[], 's1']);
});

test('a switch of sheets ends a cell drag on both', async () => {
    const grid = await mount();
    const selected = (sheet: string) => selectionText(grid.context(), sheet, true);
    await grid.step((ctx) => changeSheet(ctx, 's2'));
    await grid.pressCell(0, 0);
    await grid.step((ctx) => changeSheet(ctx, 's1'));
    await grid.send(CELLS, 'mousedown', grid.at(1, 1));
    await grid.step((ctx) => changeSheet(ctx, 's2'));
    await grid.send(CELLS, 'mousemove', grid.at(7, 5));
    expect(selected('s2')).toBe('A1');
    await grid.send(CELLS, 'mouseup', grid.at(7, 5));
    await grid.step((ctx) => changeSheet(ctx, 's1'));
    await grid.send(CELLS, 'mousemove', grid.at(7, 5));
    expect(selected('s1')).toBe('B2');
});

test.each(EDITORS)('text selected in the %s after a pick stays selected at the release', async (_, selector) => {
    const grid = await mountEditing('=');
    await grid.pressCell(0, 0);
    const field = grid.find(selector);
    await act(async () => {
        field.focus();
        selectTextOffsets(field, 1, 3);
    });
    await grid.send(selector, 'mouseup', {});
    expect(selectionTextOffsets(field)).toEqual({ start: 1, end: 3 });
});
