import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import type { CellLink } from '@workspace/lib/sheets';
import type { Op } from '@workspace/lib/sheets/ops';
import { field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, openSubmenu } from '@workspace/ui/test/menu-rows';
import type { SheetSpec } from '../../book';

installHappyDom();

const { act } = await import('react');
const { toast } = await import('sonner');
const { CELL_EDITOR, FORMULA_BAR, mountWorkbook } = await import('../mounted-workbook');
const { handleLink } = await import('../../../state');
const { CELL_GONE } = await import('../../../state/notices');
const { autosum } = await import('../../../state/writers/cells');
const { mergeCells } = await import('../../../state/writers/looks');

const toastError = spyOn(toast, 'error');
let unmount = async () => {};
afterEach(async () => {
    await unmount();
    toastError.mockClear();
});
afterAll(() => {
    toastError.mockRestore();
});

const A1_B2: Op = { kind: 'record', sheet: 's1', type: 'merge', id: 'm', set: { rect: [0, 0, 1, 1] }, whole: 1 };

async function mount(cells?: SheetSpec['cells']) {
    const grid = await mountWorkbook([{ id: 's1', name: 'One', cells }], () => null);
    unmount = grid.unmount;
    return {
        ...grid,
        enter: (selector: string) => grid.key(selector, { key: 'Enter', keyCode: 13 }),
        content: (row: number, column: number) => grid.book().sheet('s1')?.content(row, column) ?? null,
        // B2 dragged up to A1 and merged: the merge's first cell is the end of the drag, not where it began.
        mergeFromBelow: async () => {
            await grid.dragCells([1, 1], [0, 0]);
            await grid.step((ctx, apply) => mergeCells(ctx, apply, 'merge-all'));
            await grid.shown();
        },
    };
}

type Grid = Awaited<ReturnType<typeof mount>>;

const F2 = { key: 'F2', keyCode: 113 };

test.each<[string, (grid: Grid) => Promise<unknown>]>([
    ['a typed key', async () => {}],
    ['F2', (grid) => grid.key(CELL_EDITOR, F2)],
    ['Enter', (grid) => grid.enter(CELL_EDITOR)],
    ['a double click', (grid) => grid.send('.sheet-cell-table', 'dblclick', grid.at(1, 1))],
])('a text opened with %s in a merge dragged from its last cell lands in the merge', async (_, open) => {
    const grid = await mount({ A1: 'old' });
    await grid.mergeFromBelow();
    expect(grid.find(FORMULA_BAR).textContent).toBe('old');
    await open(grid);
    await grid.type(CELL_EDITOR, 'mine');
    await grid.enter(CELL_EDITOR);
    expect([grid.content(0, 0), grid.content(1, 1)]).toEqual([{ v: 'mine' }, null]);
    // Enter goes on below the merge.
    expect(grid.context().selections?.map(({ row, column }) => [row, column])).toEqual([
        [
            [2, 2],
            [0, 0],
        ],
    ]);
});

test('a text typed in the formula bar over a merge dragged from its last cell lands in the merge', async () => {
    const grid = await mount({ A1: 'old' });
    await grid.mergeFromBelow();
    await grid.type(FORMULA_BAR, 'mine');
    await grid.enter(FORMULA_BAR);
    expect([grid.content(0, 0), grid.content(1, 1)]).toEqual([{ v: 'mine' }, null]);
});

test('a drag from its last cell still stretches from there once the merge is taken off', async () => {
    const grid = await mount();
    await grid.mergeFromBelow();
    await grid.step((ctx, apply) => mergeCells(ctx, apply, 'merge-cancel'));
    await grid.pressCell(2, 2, { shiftKey: true });
    expect(grid.context().selections?.map(({ row, column }) => [row, column])).toEqual([
        [
            [1, 2],
            [1, 2],
        ],
    ]);
});

test('Shift on a header stretches from the column pressed first, also under a merged title', async () => {
    const grid = await mount({ A1: 'title' });
    await grid.dragCells([0, 0], [0, 2]);
    await grid.step((ctx, apply) => mergeCells(ctx, apply, 'merge-all'));
    await grid.pressColumn(1);
    expect(grid.find(FORMULA_BAR).textContent).toBe('title');
    await grid.pressColumn(3, { shiftKey: true });
    expect(grid.context().selections?.map(({ column }) => column)).toEqual([[1, 3]]);
});

test("a key over cells someone else merged lands in the merge, and undo gives back the merge's text", async () => {
    const grid = await mount({ A1: 'theirs' });
    await grid.pressCell(1, 1);
    await grid.peers(A1_B2);
    await grid.type(CELL_EDITOR, 'mine');
    await grid.enter(CELL_EDITOR);
    expect([grid.content(0, 0), grid.content(1, 1)]).toEqual([{ v: 'mine' }, null]);
    await grid.key(CELL_EDITOR, { key: 'z', code: 'KeyZ', ctrlKey: true });
    await grid.shown();
    expect([grid.content(0, 0), grid.content(1, 1)]).toEqual([{ v: 'theirs' }, null]);
});

test('Enter types nothing where someone else merged over the open cell, and Escape gives the grid back', async () => {
    const grid = await mount({ A1: 'theirs' });
    await grid.pressCell(1, 1);
    await grid.type(CELL_EDITOR, 'mine');
    await grid.peers(A1_B2);
    await grid.enter(CELL_EDITOR);
    expect(toastError.mock.calls).toEqual([[CELL_GONE]]);
    expect(grid.find(CELL_EDITOR).textContent).toBe('mine');
    expect([grid.content(0, 0), grid.content(1, 1)]).toEqual([{ v: 'theirs' }, null]);
    await grid.key(CELL_EDITOR, { key: 'Escape', keyCode: 27 });
    await grid.type(CELL_EDITOR, 'next');
    await grid.enter(CELL_EDITOR);
    expect(grid.content(0, 0)).toEqual({ v: 'next' });
});

test("someone else's merge that starts at the open cell keeps the text open for it", async () => {
    const grid = await mount();
    await grid.pressCell(0, 0);
    await grid.type(CELL_EDITOR, 'mine');
    await grid.peers(A1_B2);
    await grid.enter(CELL_EDITOR);
    expect([grid.content(0, 0), toastError.mock.calls]).toEqual([{ v: 'mine' }, []]);
});

test('Merge all types the open text first, and the merge keeps it', async () => {
    const grid = await mount();
    await grid.dragCells([1, 1], [0, 0]);
    await grid.type(CELL_EDITOR, 'mine');
    const menu = [...grid.container.querySelectorAll('button[aria-haspopup="menu"]')].find(
        (button) => button.textContent === 'Format',
    );
    await act(async () => {
        menu?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    await openSubmenu('Merge cells');
    await clickRow('Merge all');
    await grid.shown();
    expect([grid.content(0, 0), grid.content(1, 1)]).toEqual([{ v: 'mine' }, null]);
    expect(grid.book().sheet('s1')?.merge(1, 1)).toEqual([0, 0, 1, 1]);
});

test('Autosum over a merge with nothing to sum opens it in the merge', async () => {
    const grid = await mount();
    await grid.dragCells([1, 2], [1, 1]);
    await grid.step((ctx, apply) => mergeCells(ctx, apply, 'merge-all'));
    await grid.step((ctx, apply) => autosum(ctx, apply, 'SUM'));
    expect(grid.context().editingCellPosition).toEqual([1, 1]);
});

test('a link made on a merge dragged from its last cell lands in the merge', async () => {
    const grid = await mount({ A1: 'old' });
    await grid.mergeFromBelow();
    await grid.step(handleLink);
    expect(field('Display text')).toHaveProperty('value', 'old');
    await type('Link address', 'https://eigen.is');
    await apply();
    const link: CellLink = { type: 'webpage', address: 'https://eigen.is' };
    expect([grid.content(0, 0), grid.content(1, 1)]).toEqual([{ v: 'old', link }, null]);
});

test('Apply writes no link under cells someone else merged meanwhile, and keeps the text to copy', async () => {
    const grid = await mount({ A1: 'theirs' });
    await grid.pressCell(1, 1);
    await grid.step(handleLink);
    await grid.peers(A1_B2);
    await type('Display text', 'mine');
    await type('Link address', 'https://eigen.is');
    await apply();
    expect(toastError.mock.calls).toEqual([['The cell of this link is gone. Copy your text, then close this dialog.']]);
    expect([grid.content(0, 0), grid.content(1, 1)]).toEqual([{ v: 'theirs' }, null]);
});

function apply() {
    return act(async () => {
        const button = [...document.querySelectorAll<HTMLElement>('button')].find(
            (item) => item.textContent === 'Apply',
        );
        button?.click();
    });
}
