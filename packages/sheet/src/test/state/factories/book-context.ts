// A context whose readers read a book the test factory built: the first sheet is current, the view's lines are the
// default sizes over the grid, and under every sheet sits a blank old sheet of the grid's size, so the code that still
// reads the old state finds its sheet and nothing in it.

import { cellsOf } from '../../../engine/book/handle';
import type { Workbook } from '../../../engine/book/workbook';
import type { Context } from '../../../state/context';
import { defaultContext, updateContextWithSheetData } from '../../../state/context';
import type { Sheet } from '../../../state/types';

export function bookContext(
    workbook: Workbook,
    { rows = 20, columns = 10, ...params }: Partial<Context> & { rows?: number; columns?: number } = {},
): Context {
    const book = cellsOf(workbook);
    const sheets = book.sheets().map(
        ({ id, fields }, order): Sheet => ({
            id,
            name: fields.name,
            order,
            config: {},
            data: Array.from({ length: rows }, () => Array.from({ length: columns }, () => null)),
        }),
    );
    const ref = <T>(): { current: T | null } => ({ current: null });
    const globalCache = {
        undoList: [],
        redoList: [],
        scrollLeft: 0,
        scrollTop: 0,
        scrollListeners: new Set<() => void>(),
    };
    const ctx: Context = {
        ...defaultContext({
            globalCache,
            cellInput: ref(),
            fxInput: ref(),
            canvas: ref(),
            cellArea: ref(),
            workbookContainer: ref(),
            hooks: { current: {} },
        }),
        sheets,
        book,
        currentSheetId: sheets[0].id,
        ...params,
    };
    const current = sheets.find(({ id }) => id === ctx.currentSheetId);
    if (current?.data) updateContextWithSheetData(ctx, current.data);
    return ctx;
}
