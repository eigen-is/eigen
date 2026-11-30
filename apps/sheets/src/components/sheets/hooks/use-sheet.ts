// A workbook's collab document in the editor: the stored snapshot plus a log of edit batches, both in one Yjs document.
// It hands the Workbook that document, once, as the grid's Session reaches it: what it stores now, an append to its
// log, and every entry a peer inserts, with the index it took. A new snapshot, such as the server's fold or a restore,
// and entries deleted from the log are changes the book cannot follow: the Session is told to load the document
// again. The first worker starts while the document still syncs.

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
    // Where the Session that last opened the document takes the entries of peers, and the word to load again.
    const peersRef = useRef<Parameters<BookDocument['open']>[0] | null>(null);
    const againRef = useRef<Parameters<BookDocument['open']>[1] | null>(null);
    useEffect(warmBookWorker, []);

    const documentOf = (doc: Y.Doc): BookDocument => ({
        open: (peers, again) => {
            peersRef.current = peers;
            againRef.current = again;
            return { snapshot: readSheetsSnapshotJson(doc), entries: batchLog(doc).map(textOf) };
        },
        append: (text) => {
            const log = batchLog(doc);
            log.push([text]);
            return log.length - 1;
        },
    });

    // useCollabDoc owns the doc and provider lifecycle. There is no UndoManager: the sheet's own edit door owns undo.
    const collab = useCollabDoc({
        ownerId,
        mountId,
        pathId,
        onInit: ({ doc }) => {
            const log = batchLog(doc);
            const again = () => againRef.current?.();
            // Yjs calls this once per transaction, with the entries it inserted and, in its retains, their places in
            // the log. The tab's own entry reached its Session at the append.
            const follow = (event: Y.YArrayEvent<unknown>) => {
                if (event.transaction.local) return;
                let at = 0;
                for (const change of event.changes.delta) {
                    if (change.retain) at += change.retain;
                    // Entries deleted with no new snapshot would leave the grid with cells no joiner has.
                    if (change.delete) return again();
                    if (Array.isArray(change.insert)) {
                        peersRef.current?.(at, change.insert.map(textOf));
                        at += change.insert.length;
                    }
                }
            };
            log.observe(follow);
            sheetsStateMap(doc).observe(again);
            return () => {
                log.unobserve(follow);
                sheetsStateMap(doc).unobserve(again);
                peersRef.current = null;
                againRef.current = null;
                setStored(null);
            };
        },
        onSync: ({ doc }, isSynced) => {
            if (isSynced) setStored((held) => held ?? documentOf(doc));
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
