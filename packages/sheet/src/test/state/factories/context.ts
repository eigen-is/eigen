// A context for a test of a reader, its cells described as the old sheets: the book is the book of those sheets, read
// through the old bridge, so a test that writes its sheets afterwards loads the book again. The sheets ride beside the
// context, as no product code reads them.

import type { Sheet, SheetConfig } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { BookWorker } from '../../../engine/book/book-worker';
import type { Context } from '../../../state/index';
import { defaultContext, RangePicker } from '../../../state/index';
import { RuleAnswers } from '../../../state/rule-answers';
import { bookContentOf, bookOf } from './old-book';

export type SheetsContext = Context & { sheets: Sheet[] };

// The book of the sheets as they stand, as the editor loads it: a test that sets its sheets up in place loads it
// before it reads them through the book.
export function loaded<T extends Partial<SheetsContext>>(ctx: T): T {
    ctx.book = bookOf(ctx.sheets ?? []);
    return ctx;
}

export function selectionFactory(row: number[], column: number[], row_focus: number, column_focus: number) {
    return [
        {
            row,
            column,
            row_focus,
            column_focus,
        },
    ];
}

function refsFactory() {
    return {
        globalCache: {
            scrollLeft: 0,
            scrollTop: 0,
            scrollListeners: new Set<() => void>(),
            linkCardHeld: { current: false },
        },
        cellInput: { current: null },
        fxInput: { current: null },
        canvas: { current: null },
        cellArea: { current: null },
        workbookContainer: { current: null },
        hooks: { current: {} },
    };
}

// `config` seeds the first sheet's config — the one place a sheet config lives. The book is the book of the sheets, as
// the editor loads it; a test that writes the sheets afterwards commits, as the editor does.
export function contextFactory({
    config = {},
    ...params
}: Partial<SheetsContext> & { config?: SheetConfig } = {}): Partial<Context> & { sheets: Sheet[] } {
    const refs = refsFactory();
    const {
        sheets = [
            {
                name: 'sheet',
                id: 'id_1',
                config,
                data: [
                    [null, null, null, null],
                    [null, null, null, null],
                    [null, null, null, null],
                    [null, null, null, null],
                ],
                order: 0,
            },
            {
                name: 'sheet2',
                id: 'id_2',
                data: [
                    [null, null, null, null],
                    [null, null, null, null],
                    [null, null, null, null],
                    [null, null, null, null],
                ],
                order: 1,
            },
        ],
        ...rest
    } = params;
    // A formula rule is answered at once, by a worker's body that loads the sheets as they stand at the ask.
    const rules = new RuleAnswers((ask) => {
        const body = new BookWorker((message) => {
            if (message.t === 'answers') rules.land(message.id, message.bytes);
            else if (message.t === 'limit') rules.land(message.id, message.value);
        });
        body.take({ t: 'load', snapshot: encodeBook(bookContentOf(ctx.sheets ?? [])), entries: [] });
        body.take({ t: 'ask', ...ask });
    });
    const ctx: Partial<Context> & { sheets: Sheet[] } = {
        getRefs: () => refs,
        sheets,
        book: bookOf(sheets),
        rules,
        currentSheetId: 'id_1',
        allowEdit: true,
        selections: [
            {
                row: [0, 0],
                column: [1, 1],
                row_focus: 0,
                column_focus: 0,
            },
        ],
        editingCellPosition: [],
        visibledatarow: [20, 40, 60, 80, 100],
        visibledatacolumn: [74, 148, 222, 296, 370],
        // No view on screen, so no scroll reaches past the grid.
        cellmainWidth: 0,
        cellmainHeight: 0,
        scrollLeft: 0,
        scrollTop: 0,
        sheetViewRecord: {},
        picker: new RangePicker(),
        ...rest,
    };
    return ctx;
}

// A whole context, for code typed to take one: the editor's defaults under contextFactory's fields.
export function workbookContextFactory(params: Partial<SheetsContext> & { config?: SheetConfig } = {}): SheetsContext {
    const refs = refsFactory();
    return { ...defaultContext(refs), ...contextFactory({ getRefs: () => refs, ...params }) };
}
