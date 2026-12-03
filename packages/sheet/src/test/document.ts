// The host's document a Session loads, for a test that has no Yjs: a snapshot's text and a log, which the test reads
// and writes as a peer would, and the host's word that the document changed under the grid. A mounted grid's
// document from sheet specs.

import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch } from '@workspace/lib/sheets/ops';
import type { BookDocument } from '../state/session';
import type { SheetSpec } from './book';
import { workbookOf } from './book';

type TestDocument = {
    stored: BookDocument;
    // The log's entries, in order, with the ones the Session appended.
    log: (string | null)[];
    // A peer's batches inserted at index `at`, as the host hands them to the Session.
    peers: (at: number, ...batches: Batch[]) => void;
    // A new snapshot or entries deleted, as the host tells the Session that last opened the document.
    again: () => void;
};

// `entries` is the log as stored: a batch, a text as it is, or null for an entry that is no text.
export function documentOf(
    snapshot: string | undefined,
    entries: readonly (Batch | string | null)[] = [],
): TestDocument {
    const log = entries.map((entry) => (entry === null || typeof entry === 'string' ? entry : JSON.stringify(entry)));
    let take: Parameters<BookDocument['open']>[0] = () => {};
    let again = () => {};
    return {
        stored: {
            open: (peers, changed) => {
                take = peers;
                again = changed;
                return { snapshot, entries: [...log] };
            },
            append: (text) => log.push(text) - 1,
        },
        log,
        peers: (at, ...batches) => {
            const texts = batches.map((batch) => JSON.stringify(batch));
            log.splice(at, 0, ...texts);
            take(at, texts);
        },
        again: () => again(),
    };
}

// The document a mounted grid loads from: the specs' snapshot and an empty log.
export function stored(...specs: SheetSpec[]): { stored: BookDocument } {
    return { stored: documentOf(encodeBook(workbookOf(...specs).content())).stored };
}
