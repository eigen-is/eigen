// A workbook's collab document in the editor: the stored snapshot plus a log of edit batches, both in one Yjs document.
// It hands the Workbook that document as the grid's Session reaches it: what it stores now, an append to its log, and
// every entry a peer inserts, with the index it took. A new one is the document to load again, in a new worker: after
// a failed worker, a book that fell behind its log, a new snapshot such as the server's fold or a restore, and
// entries deleted from the log. The first worker starts while the document still syncs.

import type { CollabDoc } from '@workspace/lib/collab';
import { useCollabDoc } from '@workspace/lib/collab';
import { batchLog, readSheetsSnapshotJson, sheetsStateMap } from '@workspace/lib/sheets';
import type { BookDocument } from '@workspace/sheet';
import { warmBookWorker } from '@workspace/sheet';
import { useEffect, useRef, useState } from 'react';
import type * as Y from 'yjs';

type UseSheet = Omit<CollabDoc, 'doc' | 'undoManager'> & {
    // Null until the first sync.
    stored: BookDocument | null;
};

// A peer can store anything as an entry: one that is no text reads as null, and keeps its place in the log.
const textOf = (entry: unknown): string | null => (typeof entry === 'string' ? entry : null);

export function useSheet(ownerId: string, mountId: string, pathId: string): UseSheet {
    const [stored, setStored] = useState<BookDocument | null>(null);
    // Where the Session that last opened the document takes the entries of peers.
    const peersRef = useRef<Parameters<BookDocument['open']>[0] | null>(null);
    useEffect(warmBookWorker, []);

    const documentOf = (doc: Y.Doc, failed: boolean): BookDocument => ({
        failed,
        open: (peers) => {
            peersRef.current = peers;
            return { snapshot: readSheetsSnapshotJson(doc), entries: batchLog(doc).map(textOf) };
        },
        append: (text) => {
            const log = batchLog(doc);
            log.push([text]);
            return log.length - 1;
        },
        reload: (afterFailure) => setStored(documentOf(doc, afterFailure)),
    });

    // useCollabDoc owns the doc and provider lifecycle. There is no UndoManager: the sheet's own edit door owns undo.
    const collab = useCollabDoc({
        ownerId,
        mountId,
        pathId,
        onInit: ({ doc }) => {
            const log = batchLog(doc);
            // Before the first sync there is no grid to load again.
            const replace = () => setStored((held) => held && documentOf(doc, false));
            // Yjs calls this once per transaction, with the entries it inserted and, in its retains, their places in
            // the log. The tab's own entry reached its Session at the append.
            const follow = (event: Y.YArrayEvent<unknown>) => {
                if (event.transaction.local) return;
                let at = 0;
                for (const change of event.changes.delta) {
                    if (change.retain) at += change.retain;
                    // Entries deleted with no new snapshot would leave the grid with cells no joiner has.
                    if (change.delete) return replace();
                    if (Array.isArray(change.insert)) {
                        peersRef.current?.(at, change.insert.map(textOf));
                        at += change.insert.length;
                    }
                }
            };
            log.observe(follow);
            sheetsStateMap(doc).observe(replace);
            return () => {
                log.unobserve(follow);
                sheetsStateMap(doc).unobserve(replace);
                peersRef.current = null;
                setStored(null);
            };
        },
        onSync: ({ doc }, isSynced) => {
            if (isSynced) setStored((held) => held ?? documentOf(doc, false));
        },
    });
    const { docRef, provider, synced, offline, loaded, storageUnavailable, storageGone, loadError, unsyncedEdits } =
        collab;

    return {
        stored,
        synced,
        offline,
        loaded,
        storageUnavailable,
        storageGone,
        loadError,
        unsyncedEdits,
        docRef,
        provider,
    };
}
