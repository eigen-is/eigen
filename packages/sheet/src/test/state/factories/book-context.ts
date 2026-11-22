// A context as the editor holds one: its readers read a book the test factory built, the old state is empty, the first
// sheet is current and the view is laid out from the book's own lines. oldBookContext puts a blank old sheet under
// every sheet of the book, for the code that still reads the old state: it finds its sheet and nothing in it.

import { cellsOf } from '../../../engine/book/handle';
import type { Workbook } from '../../../engine/book/workbook';
import type { Context } from '../../../state/context';
import { defaultContext } from '../../../state/context';
import type { Sheet } from '../../../state/types';
import { settleView } from '../../../state/view';

export function bookContext(workbook: Workbook, params: Partial<Context> = {}): Context {
    const book = cellsOf(workbook);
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
        book,
        currentSheetId: book.sheets()[0].id,
        ...params,
    };
    settleView(ctx, 'all');
    return ctx;
}

export function oldBookContext(workbook: Workbook, params: Partial<Context> = {}): Context {
    const sheets = cellsOf(workbook)
        .sheets()
        .map(
            ({ id, fields }, order): Sheet => ({
                id,
                name: fields.name,
                order,
                config: {},
                data: Array.from({ length: 100 }, () => Array.from({ length: 26 }, () => null)),
            }),
        );
    return bookContext(workbook, { sheets, ...params });
}
