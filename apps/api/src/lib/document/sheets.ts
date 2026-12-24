// A workbook's Yjs doc on the server, in the transform process. A reader of its values, such as an export or the
// preview, reads the book through `readBook`. `compactBook` folds the head of the log into a new snapshot when the
// document closes, and `replaceBook` builds the book a restore or an import writes over a document.

import { batchLog, readEntry, readSheetsSnapshotJson } from '@workspace/lib/sheets';
import { decodeBook, encodeBook } from '@workspace/lib/sheets/book-codec';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import type { Workbook } from '@workspace/sheet/engine';
import { loadBook } from '@workspace/sheet/engine';
import type * as Y from 'yjs';
import type { TransformWarning } from './transform/protocol';

// The time a read gives the formulas nobody computed yet, which the shortest job that reads, a preview, has room for.
const READ_RECALC_MS = 10_000;
// What a run keeps after its deadline: the encode and the reply, a batch that started just before it, and a call the
// recalc cannot halt inside up to this size. The transform's kill bounds a longer one, such as wildcards on long texts.
const FOLD_MARGIN_MS = 5_000;

// A stored workbook as a reader of its values takes it: the book, its log landed and its formulas computed, or the
// key of why no book loads from it. A recalc past the read's time leaves `engine.settled()` false.
export function readBook(doc: Y.Doc): Workbook | RefusalKey {
    const book = openBook(doc);
    if (typeof book !== 'string') settle(book, performance.now() + READ_RECALC_MS);
    return book;
}

// The book with its log landed and nothing computed, for a reader that asks for no value.
export function openBook(doc: Y.Doc): Workbook | RefusalKey {
    // Each entry is read as the load asks for it, so one batch's parse is held at a time.
    return loadBook(readSheetsSnapshotJson(doc), batchLog(doc).toArray().values().map(readEntry));
}

// What a reader adds when the read ran out of time: the formulas it did not finish show the values they last held.
export const UNSETTLED_BOOK: TransformWarning = {
    code: 'recalc-failed',
    message: 'The formulas did not finish computing in time',
};

// The fold: the log's first entries land on the snapshot's book for the first half of the run, then it is computed
// and encoded. `deadlineAt` is the wall-clock time the run is killed at, and `folded` the entries the snapshot holds.
export function compactBook(
    snapshot: string | undefined,
    entries: readonly unknown[],
    deadlineAt: number,
): { snapshot: string; folded: number } | RefusalKey {
    // The child's own clock from here, since the wall clock is the one both processes share but can be set.
    const start = performance.now();
    const end = start + deadlineAt - Date.now() - FOLD_MARGIN_MS;
    const landBy = (start + end) / 2;
    let folded = 0;
    // Each entry is read as the load asks for it, so one batch's parse is held at a time. The first is always
    // folded, whatever the clock says: the swap checks the log by the folded entries, and none would check nothing.
    const head = function* () {
        for (const entry of entries) {
            folded += 1;
            yield readEntry(entry);
            if (performance.now() >= landBy) return;
        }
    };
    const book = loadBook(snapshot, head());
    if (typeof book === 'string') return book;
    // A book the run leaves unsettled is stored as not computed, as its content says, so no stale value is trusted.
    settle(book, end);
    return { snapshot: encodeBook(book.content()), folded };
}

// The book a replacement writes over a document, such as a restored version: that state's book, its whole log landed,
// one generation past its own and past the replaced snapshot's, so every reader skips a batch written on either.
export function replaceBook(
    current: string | undefined,
    snapshot: string | undefined,
    entries: readonly unknown[],
    deadlineAt: number,
): { snapshot: string } | RefusalKey {
    const end = performance.now() + deadlineAt - Date.now() - FOLD_MARGIN_MS;
    const book = loadBook(snapshot, entries.values().map(readEntry));
    if (typeof book === 'string') return book;
    settle(book, end);
    const replaced = current === undefined ? null : decodeBook(current);
    return { snapshot: encodeBook({ ...book.content(), g: Math.max(replaced?.g ?? 0, book.g) + 1 }) };
}

// Computes what is left to compute in one pass, which the engine halts, inside a formula too, once the clock passes
// `until`. Formulas it did not finish hold the values they last had.
function settle(book: Workbook, until: number): void {
    book.engine.recalc(() => performance.now() >= until);
}
