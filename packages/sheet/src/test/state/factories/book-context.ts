// A context as the editor holds one: its readers read a book the test factory built, the first sheet is current and the
// view is laid out from the book's own lines. A formula rule is answered at once, by a worker's body that loads the
// book as it is at the ask; answeredLater answers in a later task, as the editor's worker does, so a read before then
// finds the answers still on their way.

import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { BookWorker } from '../../../engine/book/book-worker';
import { cellsOf } from '../../../engine/book/handle';
import type { Workbook } from '../../../engine/book/workbook';
import type { Context } from '../../../state/context';
import { defaultContext } from '../../../state/context';
import { RuleAnswers } from '../../../state/rule-answers';
import { settleView } from '../../../state/view';

export function bookContext(workbook: Workbook, params: Partial<Context> = {}): Context {
    const book = cellsOf(workbook, workbook.engine);
    const ref = <T>(): { current: T | null } => ({ current: null });
    const globalCache = {
        scrollLeft: 0,
        scrollTop: 0,
        scrollListeners: new Set<() => void>(),
        linkCardHeld: { current: false },
    };
    const rules = answersOf(workbook, (land) => land());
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
        rules,
        currentSheetId: book.sheets()[0].id,
        ...params,
    };
    settleView(ctx, 'all', true);
    return ctx;
}

export function answeredLater(workbook: Workbook): RuleAnswers {
    return answersOf(workbook, (land) => setTimeout(land));
}

function answersOf(workbook: Workbook, deliver: (land: () => void) => void): RuleAnswers {
    const rules = new RuleAnswers((ask) => {
        const body = new BookWorker((message) => {
            if (message.t === 'answers') deliver(() => rules.land(message.id, message.bytes));
            else if (message.t === 'limit') deliver(() => rules.land(message.id, message.value));
        });
        body.take({ t: 'load', snapshot: encodeBook(workbook.content()), entries: [] });
        body.take({ t: 'ask', ...ask });
    });
    return rules;
}
