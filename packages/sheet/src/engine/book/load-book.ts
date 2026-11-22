// The one load of a workbook, on every host alike: the stored snapshot's text and the log's batches in, the book
// with every batch landed in log order out, or the key of the reason there is none. A document with no snapshot yet
// starts from the blank book, so its first edits name that book's one sheet on every reader. The formulas the log
// wrote are left to compute, since each host runs the engine at its own pace. Nothing calls it yet: the editor's
// session and the server's read door are its two callers.

import { decodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { generateKeyBetween } from '@workspace/lib/vector';
import { applyOps } from './apply-ops';
import { Workbook } from './workbook';

// `batches` is the log from its first entry, null where an entry is no batch. A batch is skipped whole, on every
// reader alike, when it is of another generation than the snapshot or when the book refuses it, and the clock stays
// that of the last batch that landed. A snapshot over a limit answers with that limit's key, and a text that is no
// book with `unreadable`. A throw is a defect, never an answer.
export function loadBook(snapshot: string | undefined, batches: readonly (Batch | null)[]): Workbook | RefusalKey {
    const content =
        snapshot === undefined
            ? {
                  g: 0,
                  now: 0,
                  seed: 0,
                  computed: true,
                  sheets: [
                      {
                          id: 'sheet-1',
                          fields: { name: 'Sheet1', order: generateKeyBetween(null, null) },
                          cells: [],
                          looks: [],
                          bands: [],
                          rows: [],
                          columns: [],
                          records: {},
                      },
                  ],
              }
            : decodeBook(snapshot);
    if (!content) return 'unreadable';
    try {
        const book = new Workbook(content);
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
