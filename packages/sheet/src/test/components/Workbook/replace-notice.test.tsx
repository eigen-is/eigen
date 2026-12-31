// What Replace says on a mounted Workbook of a number it leaves alone, while the other cells are replaced.

import { afterEach, expect, spyOn, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { toast } = await import('sonner');
const { mountWorkbook } = await import('../mounted-workbook');
const { replaceCells } = await import('../../../state/writers/cells');

const toastError = spyOn(toast, 'error');
afterEach(() => toastError.mockClear());

test('a number Replace leaves alone is told each time, and the other cells are still replaced', async () => {
    const { book, step, unmount } = await mountWorkbook(
        [{ id: 's1', cells: { A1: 0.12345, A2: 'v2' }, looks: [['A1', { fa: '0%' }]] }],
        () => null,
    );
    const opts = { matchCase: false, wholeWord: false, regex: false };
    const replace = (query: string, replacement: string) =>
        step((ctx, apply) => {
            const cells = [0, 1].map((r) => ({ sheetId: 's1', r, c: 0 }));
            replaceCells(ctx, apply, cells, query, replacement, opts, false);
        });
    await replace('2', '3');
    await replace('2', '3');
    const notice = "Some dates and numbers can't be replaced. Edit them in the cell.";
    expect(toastError.mock.calls).toEqual([[notice], [notice]]);
    expect(book().sheet('s1')?.value(1, 0)).toBe('v3');
    await unmount();
});
