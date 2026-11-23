// The layout of a workbook's Yjs doc: a `batches` log of edits, each entry one batch as JSON text, and a `state` map
// whose `snapshot` holds the stored snapshot's text. Its readers and writers, such as the editor, the server's fold and
// an import, reach the doc through these helpers, so they agree on that layout and on which of a peer's entries is a
// batch at all. The editor and the server do not call the batch helpers yet: they still use the old state's `ops` log,
// whose helpers stand last until that state goes, beside the same snapshot key.

import type * as Y from 'yjs';
import type { Batch } from './ops';
import { readBatch } from './ops-validate';
import type { Op } from './types';
import { isOpBatch } from './types';

// A peer can store anything as an entry, so a reader takes its batches from readEntry or readBatches.
export function batchLog(doc: Y.Doc): Y.Array<unknown> {
    return doc.getArray('batches');
}

export function appendBatch(doc: Y.Doc, batch: Batch): void {
    batchLog(doc).push([JSON.stringify(batch)]);
}

// An entry that is no valid batch within the batch budget reads as null, so every reader skips it and the batches
// after it keep their places in the log. A fold reads the entries themselves, which it hands back to writeBookSnapshot.
export function readEntry(entry: unknown): Batch | null {
    return typeof entry === 'string' ? readBatch(entry) : null;
}

// The log's batches from index `from` on, each at its entry's place.
export function readBatches(doc: Y.Doc, from = 0): (Batch | null)[] {
    return batchLog(doc).slice(from).map(readEntry);
}

// A job passes the state it read: `base`, the snapshot text then (undefined for none), and for a fold the entries it
// folded from the log's start, or null to replace the whole log. It writes only while the doc is still in that state,
// texts compared by value, and answers whether it wrote: a peer's batch among the folded ones or another writer's
// snapshot answers false.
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
            if (head.length < folded.length || head.some((entry, at) => entry !== folded[at])) return false;
        }
        sheetsStateMap(doc).set('snapshot', text);
        log.delete(0, folded?.length ?? log.length);
        return true;
    });
}

export function sheetsStateMap(doc: Y.Doc): Y.Map<unknown> {
    return doc.getMap('state');
}

// The snapshot's text, of either state; undefined before the first snapshot is written.
export function readSheetsSnapshotJson(doc: Y.Doc): string | undefined {
    const snapshot = sheetsStateMap(doc).get('snapshot');
    return typeof snapshot === 'string' ? snapshot : undefined;
}

// Each entry is one batch of ops, which every reader replays over the snapshot in order. A peer can store anything as
// an entry, so a reader takes its batches from readSheetsLog or sheetsBatchOf.
export function sheetsOpLog(doc: Y.Doc): Y.Array<unknown> {
    return doc.getArray('ops');
}

// The log's batches from index `from` on, each at its entry's place.
export function readSheetsLog(doc: Y.Doc, from = 0): Op[][] {
    return sheetsOpLog(doc).slice(from).map(sheetsBatchOf);
}

// A log entry as the batch every reader applies. One that is no batch of well-formed ops reads as an empty batch, so
// it changes nothing and the batches after it keep their places in the log.
export function sheetsBatchOf(entry: unknown): Op[] {
    return isOpBatch(entry) ? entry : [];
}

// Whether the log still opens with these very entries, compared as objects: a batch a peer wrote since is a new object,
// even one equal to a batch here.
export function sheetsLogStartsWith(doc: Y.Doc, entries: readonly unknown[]): boolean {
    const head = sheetsOpLog(doc).slice(0, entries.length);
    return head.length === entries.length && head.every((entry, i) => entry === entries[i]);
}

// A compaction passes how many of the log's first batches the snapshot holds. Every other writer passes null, and its
// snapshot replaces the whole log.
export function writeSheetsSnapshot(doc: Y.Doc, snapshotJson: string, folded: number | null): void {
    doc.transact(() => {
        sheetsStateMap(doc).set('snapshot', snapshotJson);
        const ops = sheetsOpLog(doc);
        ops.delete(0, folded ?? ops.length);
    });
}
