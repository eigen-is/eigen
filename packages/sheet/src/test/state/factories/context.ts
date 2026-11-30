import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { produce } from 'immer';
import { BookWorker } from '../../../engine/book/book-worker';
import { bookContentOf, bookOf } from '../../../engine/book/old-sheets';
import type { FormulaGraph } from '../../../engine/formula-graph';
import type { Context, SheetConfig } from '../../../state/index';
import { defaultContext, FormulaCache } from '../../../state/index';
import { execFunctionGroup } from '../../../state/modules/formula-exec';
import { RuleAnswers } from '../../../state/rule-answers';
import { settleView } from '../../../state/view';

// The formula graph the editor holds, built as the first recompute builds it.
export function heldGraph(ctx: Context): FormulaGraph {
    execFunctionGroup(ctx, []);
    const { graph } = ctx.formulaCache;
    if (graph == null) throw new Error('no formula graph');
    return graph;
}

// The book of the sheets as they stand, as the editor loads it: a test that sets its sheets up in place loads it
// before it reads them through the book.
export function loaded<T extends Partial<Context>>(ctx: T): T {
    ctx.book = bookOf(ctx.sheets ?? []);
    return ctx;
}

// What the old Workbook committed after a recipe: the old sheets a writer changed, read as a book again through the
// bridge, with the view settled on it. The old writers' tests still run on it until those writers are deleted.
export function committed(base: Context, next: Context): Context {
    if (next.sheets === base.sheets && next.allowEdit === base.allowEdit) return next;
    return produce(next, (draft: Context) => {
        draft.book = bookOf(next.sheets);
        settleView(draft, 'all', true);
    });
}

// Runs an edit as the app runs it, in a recipe and its commit, and leaves the next state in ctx for the test to read.
export function editInPlace(ctx: Context, recipe: (draft: Context) => void) {
    const next = committed(ctx, produce(ctx, recipe));
    // A recipe that changes nothing hands back ctx itself, which immer has frozen.
    if (next !== ctx) Object.assign(ctx, next);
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
            undoList: [],
            redoList: [],
            scrollLeft: 0,
            scrollTop: 0,
            scrollListeners: new Set<() => void>(),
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
}: Partial<Context> & { config?: SheetConfig } = {}): Partial<Context> {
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
        });
        body.take({ t: 'load', snapshot: encodeBook(bookContentOf(ctx.sheets ?? [])), batches: [] });
        body.take({ t: 'ask', ...ask });
    });
    const ctx: Partial<Context> = {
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
        scrollLeft: 0,
        scrollTop: 0,
        sheetViewRecord: {},
        formulaCache: new FormulaCache(),
        ...rest,
    };
    return ctx;
}

// A whole context, for code typed to take one: the editor's defaults under contextFactory's fields.
export function workbookContextFactory(params: Partial<Context> & { config?: SheetConfig } = {}): Context {
    const refs = refsFactory();
    return { ...defaultContext(refs), ...contextFactory({ getRefs: () => refs, ...params }) };
}
