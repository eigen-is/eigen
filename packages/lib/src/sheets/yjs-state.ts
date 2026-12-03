// The layout of a workbook's Yjs doc: a `batches` log of edits, each entry one batch as JSON text, and a `state` map
// whose `snapshot` holds the stored snapshot's text. Its readers and writers, such as the editor's load, the server's
// fold and a restore, reach the doc through these helpers, so they agree on that layout and on which of a peer's
// entries is a batch at all.

import type * as Y from 'yjs';
import type { Batch } from './ops';
import { readBatch } from './ops-validate';

// A peer can store anything as an entry, so a reader takes its batches from readEntry or readBatches.
export function batchLog(doc: Y.Doc): Y.Array<unknown> {
    return doc.getArray('batches');
}

// An entry that is no valid batch within the batch budget reads as null, so every reader skips it and the batches
// after it keep their places in the log.
export function readEntry(entry: unknown): Batch | null {
    return typeof entry === 'string' ? readBatch(entry) : null;
}

// The log's batches from index `from` on, each at its entry's place.
export function readBatches(doc: Y.Doc, from = 0): (Batch | null)[] {
    return batchLog(doc).slice(from).map(readEntry);
}

// Writes only while the doc still holds `base` and its log still opens with the `folded` entries (null replaces the
// whole log), so a peer's batch or another writer's snapshot since makes the write answer false.
export function writeBookSnapshot(
    doc: Y.Doc,
    text: string,
    base: string | undefined,
    folded: readonly unknown[] | null,
): boolean {
    return doc.transact(() => {
        if (readSheetsSnapshotJson(doc) !== base) return false;
        const log = batchLog(doc);
        if (folded) {
            const head = log.slice(0, folded.length);
            // By Object.is, as a NaN a peer stored is no `===` of itself.
            if (head.length < folded.length || head.some((entry, at) => !Object.is(entry, folded[at]))) return false;
        }
        sheetsStateMap(doc).set('snapshot', text);
        log.delete(0, folded?.length ?? log.length);
        return true;
    });
}

// The snapshot's text; undefined before the first snapshot is written.
export function readSheetsSnapshotJson(doc: Y.Doc): string | undefined {
    const snapshot = sheetsStateMap(doc).get('snapshot');
    return typeof snapshot === 'string' ? snapshot : undefined;
}

export function sheetsStateMap(doc: Y.Doc): Y.Map<unknown> {
    return doc.getMap('state');
}
