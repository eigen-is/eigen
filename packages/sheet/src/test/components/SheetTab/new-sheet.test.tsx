// A new sheet made while a cell is being typed in, through a real Workbook and its Session: the text is saved first, in
// a batch of its own, and a text a rule refuses stays open to fix, with no tab added.

import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow } from '@workspace/ui/test/menu-rows';
import type { SheetSpec } from '../../book';
import { listRule } from '../../state/factories/validations';

installHappyDom();

const { act } = await import('react');
const { mountWorkbook } = await import('../mounted-workbook');
const { openCellEditor } = await import('../../../state/modules/cell-editor');
const { toast } = await import('sonner');

const toastError = spyOn(toast, 'error');
afterAll(() => {
    toastError.mockRestore();
});
afterEach(() => {
    toastError.mockClear();
});

// One sheet with the editor open on B3, which takes yes, no or 42, and `text` typed in it.
async function typing(text: string) {
    const rule: DataValidationRule = { ...listRule(['yes', 'no', '42']), reject: 1 };
    const records: SheetSpec['records'] = { validation: { v: { ranges: [[2, 1, 2, 1]], order: 'a0', rule } } };
    const grid = await mountWorkbook([{ id: 'S', name: 'One', records }], () => null);
    await grid.step((ctx) => openCellEditor(ctx, 2, 1));
    const input = grid.find('#sheet-rich-text-editor');
    input.innerText = text;
    const tabs = () =>
        [...grid.container.querySelectorAll('[role="button"]')].map((tab) => [
            tab.textContent,
            tab.getAttribute('aria-current'),
        ]);
    return { ...grid, input, tabs };
}

type Grid = Awaited<ReturnType<typeof typing>>;

describe.each<[string, (grid: Grid) => Promise<void>]>([
    ['the New sheet button', ({ find }) => act(async () => find('button[aria-label="New sheet"]').click())],
    [
        'Insert › Sheet',
        async ({ container }) => {
            const insert = [...container.querySelectorAll('button[aria-haspopup="menu"]')].find(
                (button) => button.textContent === 'Insert',
            );
            await act(async () => {
                insert?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            });
            await clickRow('Sheet');
        },
    ],
])('%s', (_, addTab) => {
    test('saves the text being typed, then adds a tab and shows it', async () => {
        const grid = await typing('42');
        await addTab(grid);
        expect(grid.book().sheet('S')?.value(2, 1)).toBe(42);
        expect(grid.tabs()).toEqual([
            ['One', null],
            ['Sheet2', 'true'],
        ]);
        expect(grid.context().editingCellPosition).toEqual([]);
        expect(grid.batches.map((ops) => ops.map(({ kind }) => kind))).toEqual([['input'], ['sheet']]);
    });

    test('keeps a text a rule refuses open to fix, says why and adds no tab', async () => {
        const grid = await typing('maybe');
        await addTab(grid);
        expect(grid.tabs()).toEqual([['One', 'true']]);
        expect(grid.context().editingCellPosition).toEqual([2, 1]);
        expect(grid.input.innerText).toBe('maybe');
        expect(document.activeElement === grid.input).toBe(true);
        expect(toastError.mock.calls).toEqual([['Input must be an item on the specified list.']]);
        expect(grid.batches).toEqual([]);
    });
});
