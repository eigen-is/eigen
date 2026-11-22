// The layout of a workbook's Yjs doc: a `batches` log of edits, each entry one batch as JSON text, and a `state` map
// that holds the stored snapshot, the text of a whole book. Its readers and writers, such as the editor, the server's
// fold and an import, reach the doc through these helpers, so they agree on that layout and on which of a peer's
// entries is a batch at all. The editor and the server do not call the batch helpers yet: they still use the `ops`
// log of the old state, whose helpers stand below until that state goes.

import type * as Y from 'yjs';
import type { Batch } from './ops';
import { readBatch } from './ops-validate';
import type { Op } from './types';
import { isOpBatch } from './types';

// A peer can store anything as an entry, so a reader takes its batches from readBatches.
export function batchLog(doc: Y.Doc): Y.Array<unknown> {
    return doc.getArray('batches');
}

export function appendBatch(doc: Y.Doc, batch: Batch): void {
    batchLog(doc).push([JSON.stringify(batch)]);
}

// The log's batches from index `from` on, each at its entry's place. An entry that is no valid batch within the batch
// budget reads as null, so every reader skips it and the batches after it keep their places in the log.
export function readBatches(doc: Y.Doc, from = 0): (Batch | null)[] {
    return batchLog(doc)
        .slice(from)
        .map((entry) => (typeof entry === 'string' ? readBatch(entry) : null));
}

// A fold passes how many of the log's first batches the snapshot holds. Every other writer passes null, and its
// snapshot replaces the whole log.
export function writeBookSnapshot(doc: Y.Doc, text: string, folded: number | null): void {
    doc.transact(() => {
        sheetsStateMap(doc).set('snapshot', text);
        const log = batchLog(doc);
        log.delete(0, folded ?? log.length);
    });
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

export function sheetsStateMap(doc: Y.Doc): Y.Map<unknown> {
    return doc.getMap('state');
}

// The snapshot JSON; undefined before the first snapshot is written.
export function readSheetsSnapshotJson(doc: Y.Doc): string | undefined {
    const snapshot = sheetsStateMap(doc).get('snapshot');
    return typeof snapshot === 'string' ? snapshot : undefined;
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
