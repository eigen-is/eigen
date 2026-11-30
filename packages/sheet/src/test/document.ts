// The host's document a Session loads, for a test that has no Yjs: a snapshot's text and a log, which the test reads
// and writes as a peer would, and what the Session asked of its host. A mounted grid's document from sheet specs.

import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch } from '@workspace/lib/sheets/ops';
import type { BookDocument } from '../state/session';
import type { SheetSpec } from './book';
import { workbookOf } from './book';

type TestDocument = {
    stored: BookDocument;
    // The log's entries, in order, with the ones the Session appended.
    log: (string | null)[];
    // Each reload the Session asked for, with whether a failed worker did.
    reloads: boolean[];
    // A peer's batches inserted at index `at`, as the host hands them to the Session.
    peers: (at: number, ...batches: Batch[]) => void;
};

// `entries` is the log as stored: a batch, a text as it is, or null for an entry that is no text.
export function documentOf(
    snapshot: string | undefined,
    entries: readonly (Batch | string | null)[] = [],
    failed = false,
): TestDocument {
    const log = entries.map((entry) => (entry === null || typeof entry === 'string' ? entry : JSON.stringify(entry)));
    const reloads: boolean[] = [];
    let take: Parameters<BookDocument['open']>[0] = () => {};
    return {
        stored: {
            failed,
            open: (peers) => {
                take = peers;
                return { snapshot, entries: [...log] };
            },
            append: (text) => log.push(text) - 1,
            reload: (afterFailure) => {
                reloads.push(afterFailure);
            },
        },
        log,
        reloads,
        peers: (at, ...batches) => {
            const texts = batches.map((batch) => JSON.stringify(batch));
            log.splice(at, 0, ...texts);
            take(at, texts);
        },
    };
}

// The document a mounted grid loads from: the specs' snapshot and an empty log. A test that renders the grid again hands
// it the same document, as a host does, since a new one is a document to load again.
export function stored(...specs: SheetSpec[]): { stored: BookDocument } {
    return { stored: documentOf(encodeBook(workbookOf(...specs).content())).stored };
}
