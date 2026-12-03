// The one load of a workbook, on every host alike: the stored snapshot's text and the log's batches in, the book
// with every batch landed in log order out, or the key of the reason there is none. A document with no snapshot yet
// starts from the blank book, so its first edits name that book's one sheet on every reader; the editor shows the same
// blank book for a document it refuses. The formulas the log wrote are left to compute, since each host runs the
// engine at its own pace: the editor's worker, and the server's read, fold and replacement of a document.

import { decodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { applyOps } from './apply-ops';
import { blankSheet } from './dress';
import { Workbook } from './workbook';

// The book of a document with no snapshot yet: one empty sheet, Sheet1.
export function blankBook(): Workbook {
    return new Workbook({ g: 0, now: 0, seed: 0, computed: true, formulas: [], sheets: [blankSheet()] });
}

// `batches` is the log from its first entry, null where an entry is no batch, each taken as the one before has landed;
// a batch of another generation or one the book refuses is skipped whole. A throw is a defect, never an answer.
export function loadBook(snapshot: string | undefined, batches: Iterable<Batch | null>): Workbook | RefusalKey {
    const content = snapshot === undefined ? undefined : decodeBook(snapshot);
    if (content === null) return 'unreadable';
    try {
        const book = content ? new Workbook(content) : blankBook();
        for (const batch of batches) {
            if (batch?.g !== book.g) continue;
            try {
                applyOps(book, batch.ops);
            } catch (error) {
                if (error instanceof Refusal) continue;
                throw error;
            }
            book.setClock(batch.now, batch.seed);
        }
        return book;
    } catch (error) {
        if (error instanceof Refusal) return error.key;
        throw error;
    }
}
