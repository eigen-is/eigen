import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import type { CellLink } from '@workspace/lib/sheets';
import type { Op } from '@workspace/lib/sheets/ops';
import { field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { workers } from '../../workers';

installHappyDom();

const { act } = await import('react');
const { toast } = await import('sonner');
const { CELL_EDITOR, lines, mountWorkbook } = await import('../mounted-workbook');
const { handleLink, showLinkCard } = await import('../../../state');
const { insertLines } = await import('../../../state/writers/lines');

const toastError = spyOn(toast, 'error');
let unmount = async () => {};
afterEach(async () => {
    await unmount();
    toastError.mockClear();
});
afterAll(() => {
    toastError.mockRestore();
});

const PAGE: CellLink = { type: 'webpage', address: 'https://eigen.is' };
const TO_C1: CellLink = { type: 'range', ref: { sheet: 's1', rect: [0, 2, 0, 2] } };

// B3 selected, which holds "three" and `link`.
async function mount(link?: CellLink) {
    const grid = await mountWorkbook(
        [
            { id: 's1', name: 'One', cells: { B2: 'two', B3: { v: 'three', link }, B4: 'four' } },
            { id: 's2', name: 'Two' },
        ],
        () => null,
    );
    unmount = grid.unmount;
    await grid.pressCell(2, 1);
    const click = (name: string) =>
        act(async () => {
            const target = [...document.querySelectorAll<HTMLElement>('button')].find(
                (button) => (button.textContent || button.getAttribute('aria-label')) === name,
            );
            if (!target) throw new Error(`no ${name}`);
            target.click();
        });
    return {
        ...grid,
        click,
        openDialog: () => grid.step(handleLink),
        content: (row: number, column: number) => grid.book().sheet('s1')?.content(row, column),
        title: () => document.querySelector('[role="dialog"] h2')?.textContent,
        selected: () => grid.context().selections?.map(({ row, column }) => [row[0], column[0]]),
    };
}

test.each<[string, Op, [row: number, column: number]]>([
    ['a row inserted above', lines(true, true, 0), [3, 1]],
    ['a row deleted above', lines(true, false, 0), [1, 1]],
    ['a column inserted before', lines(false, true, 0), [2, 2]],
    ['a sort', { kind: 'reorder', sheet: 's1', rect: [1, 1, 3, 1], rows: true, order: [1, 2, 0] }, [1, 1]],
    ['a cut-paste', { kind: 'move', sheet: 's1', from: [2, 1, 2, 1], toSheet: 's1', toRow: 5, toColumn: 3 }, [5, 3]],
])("Apply writes the link on the cell where %s by a peer moved it, beside the peer's text", async (_, op, to) => {
    const grid = await mount();
    await grid.openDialog();
    const theirs: Op = { kind: 'input', sheet: 's1', cells: [[2, 1, { v: 'theirs' }]] };
    await grid.peers(op, theirs);
    await type('Display text', 'mine');
    await type('Link address', PAGE.address);
    await grid.click('Apply');
    expect([grid.content(...to), grid.content(2, 1)]).toEqual([{ v: 'mine', link: PAGE }, { v: 'theirs' }]);
    expect(grid.title()).toBeUndefined();
});

test('with two ranges selected the link goes on the cell worked in, the last one pressed', async () => {
    const grid = await mount();
    await grid.pressCell(3, 1, { ctrlKey: true, metaKey: true });
    await grid.openDialog();
    expect(field('Display text')).toHaveProperty('value', 'four');
});

test('Apply writes the link on the sheet a peer cut the cell to', async () => {
    const grid = await mount();
    await grid.openDialog();
    await grid.peers({ kind: 'move', sheet: 's1', from: [2, 1, 2, 1], toSheet: 's2', toRow: 0, toColumn: 0 });
    await type('Link address', PAGE.address);
    await grid.click('Apply');
    expect([grid.book().sheet('s2')?.content(0, 0), grid.content(0, 0)]).toEqual([{ v: 'three', link: PAGE }, null]);
});

test('Apply writes the link on the cell where an undo on its way as the dialog opened moved it', async () => {
    const grid = await mount();
    workers.keep(true);
    await grid.step((ctx, apply) => insertLines(ctx, apply, true, true));
    await act(async () => workers.deliver());
    await grid.pressCell(3, 1);
    await grid.key(CELL_EDITOR, { key: 'z', code: 'KeyZ', ctrlKey: true });
    await grid.openDialog();
    await act(async () => workers.deliver());
    workers.keep(false);
    await type('Link address', PAGE.address);
    await grid.click('Apply');
    expect([grid.content(2, 1), grid.content(3, 1)]).toEqual([{ v: 'three', link: PAGE }, { v: 'four' }]);
});

test.each<[string, Op]>([
    ['with its row', lines(true, false, 2)],
    ['with its column', lines(false, false, 1)],
    ['with its sheet', { kind: 'sheet', delete: ['s1'] }],
    ['under a paste', { kind: 'move', sheet: 's1', from: [3, 1, 3, 1], toSheet: 's1', toRow: 2, toColumn: 1 }],
    ['under a merge', { kind: 'record', sheet: 's1', type: 'merge', id: 'm', set: { rect: [1, 0, 2, 1] }, whole: 1 }],
])('Apply writes nothing once the cell is gone %s, and keeps the text to copy', async (_, op) => {
    const grid = await mount();
    await grid.openDialog();
    await grid.peers(op);
    await type('Display text', 'mine');
    await type('Link address', PAGE.address);
    await grid.click('Apply');
    expect(grid.batches).toEqual([]);
    expect(toastError.mock.calls).toEqual([['The cell of this link is gone. Copy your text, then close this dialog.']]);
    expect(field('Display text')).toHaveProperty('value', 'mine');
});

test('a pick a peer inserts a row during comes back to the cell where it stands, and Apply lands there', async () => {
    const grid = await mount(TO_C1);
    await grid.openDialog();
    await grid.click('Select cell range');
    await grid.pressCell(5, 3);
    await grid.peers(lines(true, true, 0));
    await grid.click('Select');
    expect(grid.selected()).toEqual([[3, 1]]);
    await grid.click('Apply');
    const link: CellLink = { type: 'range', ref: { sheet: 's1', rect: [5, 3, 5, 3] } };
    expect([grid.content(2, 1), grid.content(3, 1)]).toEqual([{ v: 'two' }, { v: 'three', link }]);
});

test('a pick for a link on merged cells comes back to the first of them, and Apply lands there', async () => {
    const grid = await mount(TO_C1);
    await grid.peers({ kind: 'record', sheet: 's1', type: 'merge', id: 'm', set: { rect: [2, 1, 3, 2] }, whole: 1 });
    await grid.openDialog();
    await grid.click('Select cell range');
    await grid.pressCell(5, 3);
    await grid.click('Select');
    expect(grid.selected()).toEqual([[2, 1]]);
    await grid.click('Apply');
    expect(grid.content(2, 1)?.link).toEqual({ type: 'range', ref: { sheet: 's1', rect: [5, 3, 5, 3] } });
});

test.each<[string, Op, selected: [row: number, column: number]]>([
    ['cell', lines(true, false, 2), [5, 3]],
    ['sheet', { kind: 'sheet', delete: ['s1'] }, [0, 0]],
])('a pick selects no other cell once the %s of the link is deleted', async (_, op, selected) => {
    const grid = await mount(TO_C1);
    await grid.openDialog();
    await grid.click('Select cell range');
    await grid.pressCell(5, 3);
    await grid.peers(op);
    await grid.click('Cancel');
    expect([grid.title(), grid.selected()]).toEqual(['Edit link', [selected]]);
});

test('the range picker opens under the cell where it stands', async () => {
    const grid = await mount(TO_C1);
    await grid.openDialog();
    await grid.peers(lines(true, true, 0));
    await grid.click('Select cell range');
    const { left, top } = document.querySelector<HTMLElement>('[role="dialog"]')?.style ?? {};
    const { visibledatarow, visibledatacolumn } = grid.context();
    expect([left, top]).toEqual([`${visibledatacolumn[0]}px`, `${visibledatarow[3] + 5}px`]);
});

test("Edit link as a peer's row lands opens no dialog on the cell that took the card's place", async () => {
    const grid = await mount(PAGE);
    await grid.step((ctx) => showLinkCard(ctx, 2, 1));
    // The click comes before the frame that would show the peer's row and close the card.
    await act(async () => {
        const landed = grid.peers(lines(true, true, 0));
        await grid.click('Edit link');
        await landed;
    });
    expect([grid.title(), grid.context().linkTarget]).toEqual([undefined, undefined]);
});

test("Go to as a peer's row lands follows no link of the cell that took the card's place", async () => {
    const grid = await mount(TO_C1);
    await grid.step((ctx) => showLinkCard(ctx, 2, 1));
    const link: CellLink = { type: 'sheet', sheet: 's2' };
    // The click comes before the frame that would show the peer's row and close the card.
    await act(async () => {
        const landed = grid.peers(lines(true, true, 0), {
            kind: 'input',
            sheet: 's1',
            cells: [[2, 1, { v: 'x', link }]],
        });
        await grid.click('Go to One!C1');
        await landed;
    });
    expect(grid.context().currentSheetId).toBe('s1');
    expect(grid.selected()).toEqual([[3, 1]]);
});

test('a dialog opened on a link to moved cells keeps it on them as the text is changed', async () => {
    const grid = await mount({ type: 'range', ref: { sheet: 's1', rect: [4, 2, 4, 2] } });
    await grid.openDialog();
    await grid.peers(lines(true, true, 3));
    await type('Display text', 'mine');
    await grid.click('Apply');
    const link: CellLink = { type: 'range', ref: { sheet: 's1', rect: [5, 2, 5, 2] } };
    expect(grid.content(2, 1)).toEqual({ v: 'mine', link });
});

// The cell that comes to the card's place holds a link too, which its Remove and Edit would act on.
test.each([
    ['closes when its cell moves', lines(true, true, 0), false],
    ['closes when its cell is deleted', lines(true, false, 2), false],
    ['stays when lines of another sheet move', { ...lines(true, true, 0), sheet: 's2' }, true],
])('the link card %s', async (_, op, stays) => {
    const grid = await mount(PAGE);
    await grid.step((ctx) => showLinkCard(ctx, 2, 1));
    await grid.peers(op, { kind: 'input', sheet: 's1', cells: [[2, 1, { v: 'theirs', link: PAGE }]] });
    expect(document.querySelector('button[aria-label="Remove link"]') !== null).toBe(stays);
});
