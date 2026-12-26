// Presses on the grid while several ranges are selected: only the last one has a move band and a fill handle, as in
// Google Sheets, so no drag writes a range the person didn't press.
import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { mountWorkbook } = await import('../mounted-workbook');
const { selectionText } = await import('../../../state');

const CELLS = '.sheet-cell-table';
const ADD = { metaKey: true };
type Grid = Awaited<ReturnType<typeof mount>>;

async function mount() {
    const grid = await mountWorkbook([{ id: 's1', name: 'One', cells: { A1: 1, D5: 2 } }], () => null);
    const ranges = () => [...grid.container.querySelectorAll('.sheet-cell-selected')];
    return {
        ...grid,
        ranges,
        selected: () => selectionText(grid.context(), 's1', true),
        // What a press on a range's border or corner lands on: its handle, or else the cells.
        handleOf: (range: number, handle: string) => ranges()[range].querySelector(handle) ?? grid.find(CELLS),
    };
}

test.each([
    ['border', '.sheet-cs-draghandle'],
    ['corner', '.sheet-cs-fillhandle'],
])("a drag from an earlier range's %s writes nothing and selects from the cell pressed", async (_, handle) => {
    const grid = await mount();
    await grid.pressCell(0, 0);
    await grid.pressCell(4, 3, ADD);
    await grid.send(grid.handleOf(0, handle), 'mousedown', grid.at(0, 0));
    await grid.send(CELLS, 'mousemove', grid.at(2, 1));
    await grid.send(CELLS, 'mouseup', grid.at(2, 1));
    expect([grid.batches, grid.selected()]).toEqual([[], 'A1:B3']);
});

test("a drag from the last range's border moves that range alone, in one step", async () => {
    const grid = await mount();
    await grid.pressCell(0, 0);
    await grid.pressCell(4, 3, ADD);
    await grid.send(grid.handleOf(1, '.sheet-cs-draghandle'), 'mousedown', grid.at(4, 3));
    await grid.send(CELLS, 'mousemove', grid.at(7, 5));
    await grid.send(CELLS, 'mouseup', grid.at(7, 5));
    expect(grid.batches).toEqual([
        [{ kind: 'move', sheet: 's1', from: [4, 3, 4, 3], toSheet: 's1', toRow: 7, toColumn: 5 }],
    ]);
});

test("a drag of the last range's fill handle fills from that range alone", async () => {
    const grid = await mount();
    await grid.pressCell(0, 0);
    await grid.pressCell(4, 3, ADD);
    await grid.send(grid.handleOf(1, '.sheet-cs-fillhandle'), 'mousedown', grid.at(4, 3));
    await grid.send(CELLS, 'mousemove', grid.at(6, 3));
    await grid.send(CELLS, 'mouseup', grid.at(6, 3));
    const sheet = grid.book().sheet('s1');
    expect([grid.batches.length, sheet?.value(5, 3), sheet?.value(6, 3), sheet?.value(1, 0)]).toEqual([1, 2, 2, null]);
});

test('a Cmd press that takes a range away starts no drag, and one on another cell adds and drags one', async () => {
    const grid = await mount();
    const drag = async (from: MouseEventInit, to: MouseEventInit) => {
        await grid.send(CELLS, 'mousedown', { ...from, ...ADD });
        await grid.send(CELLS, 'mousemove', { ...to, ...ADD });
        await grid.send(CELLS, 'mouseup', { ...to, ...ADD });
        return grid.selected();
    };
    await grid.pressCell(0, 0);
    expect(await drag(grid.at(4, 3), grid.at(5, 4))).toBe('A1, D5:E6');
    expect(await drag(grid.at(5, 4), grid.at(7, 5))).toBe('A1');
    expect(await drag(grid.at(4, 3), grid.at(5, 4))).toBe('A1, D5:E6');
    expect(await drag(grid.at(0, 0), grid.at(7, 5))).toBe('D5:E6');
    // The only range stays, and stays as it is.
    expect(await drag(grid.at(5, 4), grid.at(4, 4))).toBe('D5:E6');
});

test("a double click on the last range's border opens its active cell, not the first range's", async () => {
    const grid = await mount();
    await grid.pressCell(0, 0);
    await grid.send(CELLS, 'mousedown', { ...grid.at(7, 5), ...ADD });
    await grid.send(CELLS, 'mousemove', { ...grid.at(4, 3), ...ADD });
    await grid.send(CELLS, 'mouseup', { ...grid.at(4, 3), ...ADD });
    await grid.send(grid.handleOf(1, '.sheet-cs-draghandle'), 'dblclick', grid.at(4, 3));
    expect(grid.context().editingCellPosition).toEqual([7, 5]);
});

// React keeps the second of two highlights with one key on the page.
test.each([
    ['row', (grid: Grid) => grid.pressRow(2, ADD)],
    ['column', (grid: Grid) => grid.pressColumn(2, ADD)],
] as const)('a %s Cmd-clicked twice leaves no highlight behind', async (_, press) => {
    const grid = await mount();
    await grid.pressCell(0, 0);
    await press(grid);
    await press(grid);
    await grid.pressCell(1, 1);
    expect(grid.ranges().length).toBe(1);
});
