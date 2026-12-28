import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, menuRows, openSubmenu, rowLabel } from '@workspace/ui/test/menu-rows';

installHappyDom();

const { act } = await import('react');
const { CELL_EDITOR, mountWorkbook } = await import('../mounted-workbook');
const { selectionTextOffsets } = await import('../../../state/modules/cursor');

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    mock.restore();
});

const CELLS = '.sheet-cell-table';

// A1 open with the text typed in it, beside B1 with "keep".
async function mount(text: string) {
    const cells = { B1: 'keep' };
    const grid = await mountWorkbook([{ id: 's1', name: 'One', cells }], () => null);
    unmount = grid.unmount;
    await grid.pressCell(0, 0);
    await grid.type(CELL_EDITOR, text);
    // A right press as the browser sends it, with the menu it opens.
    const rightPress = async (selector: string, at: MouseEventInit) => {
        const init = { ...at, button: 2 };
        for (const type of ['mousedown', 'mouseup', 'contextmenu']) await grid.send(selector, type, init);
    };
    // A still finger, past the half second that opens a menu, with none of a mouse's events.
    const longPress = async (at: MouseEventInit) => {
        const init = { ...at, bubbles: true, pointerType: 'touch' };
        await act(async () => grid.find(CELLS).dispatchEvent(new PointerEvent('pointerdown', init)));
        await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));
        await act(async () => grid.find(CELLS).dispatchEvent(new PointerEvent('pointerup', init)));
    };
    const openMenu = async (label: string) => {
        const menu = [...grid.container.querySelectorAll('button[aria-haspopup="menu"]')].find(
            (button) => button.textContent === label,
        );
        await act(async () => {
            menu?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        });
    };
    return {
        ...grid,
        rightPress,
        longPress,
        openMenu,
        enter: () => grid.key(CELL_EDITOR, { key: 'Enter', keyCode: 13 }),
        open: () => grid.context().editingCellPosition,
        text: () => grid.find(CELL_EDITOR).textContent,
        selected: () => grid.context().selections?.map(({ row, column }) => [row[0], column[0]]),
        value: (row: number, column: number) => grid.book().sheet('s1')?.value(row, column) ?? null,
    };
}

type Grid = Awaited<ReturnType<typeof mount>>;

test.each<[string, (grid: Grid) => Promise<void>, [number, number]]>([
    ['another cell', (grid) => grid.rightPress(CELLS, grid.at(4, 2)), [4, 2]],
    ['another cell with a finger', (grid) => grid.longPress(grid.at(4, 2)), [4, 2]],
    ['the corner', (grid) => grid.rightPress('.sheet-left-top', {}), [0, 0]],
])('a right press on %s types the open text into its own cell first', async (_, press, selected) => {
    const grid = await mount('mine');
    await press(grid);
    expect([grid.open(), grid.value(0, 0), grid.selected()]).toEqual([[], 'mine', [selected]]);
});

// A menu would act on the cell selected before, as Delete row then deletes another row than the pressed one.
test.each<[string, (grid: Grid) => Promise<void>]>([
    ['a cell', (grid) => grid.rightPress(CELLS, grid.at(4, 2))],
    ['a cell with a finger', (grid) => grid.longPress(grid.at(4, 2))],
    ['a row header', (grid) => grid.rightPress('.sheet-row-header', { ...grid.at(4, 0), clientX: -5 })],
])('a right press on %s while a formula waits for its cells opens no menu and leaves the formula', async (_, press) => {
    const grid = await mount('=SUM(');
    await press(grid);
    expect([grid.text(), grid.open(), grid.batches, grid.selected(), menuRows()]).toEqual([
        '=SUM(',
        [0, 0],
        [],
        [[0, 0]],
        [],
    ]);
});

// WebKit takes the caret out of the formula on the way to the contextmenu event.
test('a right press that takes the caret out of a waiting formula leaves it open, with the caret back', async () => {
    const grid = await mount('=SUM(');
    const field = grid.find(CELL_EDITOR);
    await grid.send(CELLS, 'mousedown', { ...grid.at(4, 2), button: 2 });
    document.getSelection()?.removeAllRanges();
    await grid.send(CELLS, 'contextmenu', { ...grid.at(4, 2), button: 2 });
    expect([grid.text(), grid.open(), grid.batches, menuRows()]).toEqual(['=SUM(', [0, 0], [], []]);
    expect(selectionTextOffsets(field)).toEqual({ start: 5, end: 5 });
});

test('a right press beside a text its cell refuses opens no menu', async () => {
    const grid = await mount('mine');
    await grid.step((ctx) => {
        ctx.editingCellGone = true;
    });
    await grid.rightPress(CELLS, grid.at(4, 2));
    expect([grid.text(), grid.open(), grid.selected(), menuRows()]).toEqual(['mine', [0, 0], [[0, 0]], []]);
});

test('Auto SUM after a right press elsewhere leaves the text typed before it', async () => {
    const grid = await mount('mine');
    await grid.rightPress(CELLS, grid.at(4, 2));
    await act(async () => {
        document
            .querySelector('[role="menu"]')
            ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await grid.openMenu('Insert');
    await openSubmenu('Auto SUM');
    await clickRow('Sum (SUM)');
    expect([grid.open(), grid.value(0, 0)]).toEqual([[4, 2], 'mine']);
});

test("Paste in the open cell's own menu lands the clipboard, and Enter types nothing over it", async () => {
    const grid = await mount('mine');
    spyOn(navigator.clipboard, 'read').mockResolvedValue([
        {
            presentationStyle: 'unspecified',
            types: ['text/plain'],
            getType: async (type) => new Blob(['pasted'], { type }),
        },
    ]);
    await grid.rightPress(CELL_EDITOR, grid.at(0, 0));
    const paste = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (row) => rowLabel(row) === 'Paste',
    );
    await act(async () => paste?.click());
    await waitUntil(() => grid.value(0, 0) === 'pasted', 'the paste landed');
    await grid.enter();
    expect(grid.value(0, 0)).toBe('pasted');
});

test('Split text splits the text just typed in the open cell', async () => {
    const grid = await mount('a,b');
    await grid.openMenu('Data');
    await clickRow('Split text');
    expect([grid.open(), grid.value(0, 0)]).toEqual([[], 'a,b']);
});

const cellMenu = (grid: Grid) => grid.rightPress(CELL_EDITOR, grid.at(0, 0));
const editMenu = async (grid: Grid) => {
    await grid.openMenu('Edit');
    await openSubmenu('Delete');
};

test.each<[string, string, (grid: Grid) => Promise<void>]>([
    ['Clear contents', "the open cell's own menu", cellMenu],
    ['Tick box', "the open cell's own menu", cellMenu],
    ['Clear contents', 'the Edit menu', editMenu],
    ['Tick box', 'the Insert menu', (grid) => grid.openMenu('Insert')],
])('%s in %s lasts past Enter', async (row, _, open) => {
    const grid = await mount('mine');
    await open(grid);
    await clickRow(row);
    await grid.shown();
    await grid.enter();
    expect(grid.value(0, 0)).not.toBe('mine');
});
