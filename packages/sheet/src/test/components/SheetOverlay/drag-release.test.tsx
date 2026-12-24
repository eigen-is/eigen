import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { mountWorkbook } = await import('../mounted-workbook');
const { CellRangeDialog } = await import('../../../components/CellRangeDialog');
const { useDialog } = await import('../../../hooks/useDialog');
const { selectionText } = await import('../../../state');
const { changeSheet } = await import('../../../state/view');
const { selectionTextOffsets, selectTextOffsets } = await import('../../../state/modules/cursor');
type Op = import('@workspace/lib/sheets/ops').Op;

const CELLS = '.sheet-cell-table';
const EDITOR = '#sheet-rich-text-editor';
const FORMULA_BAR = '#sheet-functionbox-cell';

// happy-dom keeps a selection in an unmounted editor, where the next test's grid would still read it.
afterEach(() => document.getSelection()?.removeAllRanges());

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
    const editor = grid.find(EDITOR);
    await grid.pressCell(4, 3);
    await grid.send(CELLS, 'dblclick', grid.at(4, 3));
    await act(async () => {
        editor.focus();
        if (text === 'text') return;
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: text, keyCode: 187, bubbles: true }));
        editor.textContent = text;
        selectTextOffsets(editor, 1, 1);
        editor.dispatchEvent(new Event('input', { bubbles: true }));
    });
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
    await drag(grid, handle, from, grid.at(4, 3), EDITOR);
    await grid.send(CELLS, 'mousemove', grid.at(7, 5));
    await grid.send(CELLS, 'mouseup', grid.at(7, 5));
    expect(grid.batches).toEqual([...written]);
    expect(grid.editor.textContent).toBe(shown);
});

test('a column resize after a row resize released over the open editor writes only its own size', async () => {
    const grid = await mountEditing('text');
    await drag(grid, '.sheet-rows-change-size', ROW_EDGE, grid.at(4, 3), EDITOR);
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

test.each([
    ['cell editor', EDITOR],
    ['formula bar', FORMULA_BAR],
])('text selected in the %s after a pick stays selected at the release', async (_, selector) => {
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
