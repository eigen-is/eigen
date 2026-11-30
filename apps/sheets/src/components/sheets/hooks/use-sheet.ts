// A workbook's collab document in the editor: the stored snapshot plus a log of edit batches, both in one Yjs document.
// It reads both once, at the first sync, for the Workbook to load as it mounts, and starts the workbook's worker
// while the document still syncs, ending it if the page closes before the Workbook took it. The grid is read-only for
// now, so the tab sends nothing, and it does not follow what arrives after that read.

import type { CollabDoc } from '@workspace/lib/collab';
import { useCollabDoc } from '@workspace/lib/collab';
import { readBatches, readSheetsSnapshotJson } from '@workspace/lib/sheets';
import type { Batch } from '@workspace/lib/sheets/ops';
import { warmBookWorker } from '@workspace/sheet';
import { useEffect, useState } from 'react';

type UseSheet = Omit<CollabDoc, 'doc' | 'undoManager'> & {
    // The document as the first sync stored it: its snapshot's text, none before the first fold, and its log, null
    // where an entry is no batch. Null until that sync.
    stored: { snapshot: string | undefined; batches: (Batch | null)[] } | null;
};

export function useSheet(ownerId: string, mountId: string, pathId: string): UseSheet {
    const [stored, setStored] = useState<UseSheet['stored']>(null);
    useEffect(warmBookWorker, []);

    // useCollabDoc owns the doc and provider lifecycle. There is no UndoManager: the sheet's own edit door owns undo.
    const collab = useCollabDoc({
        ownerId,
        mountId,
        pathId,
        onSync: ({ doc }, isSynced) => {
            if (!isSynced) return;
            setStored((held) => held ?? { snapshot: readSheetsSnapshotJson(doc), batches: readBatches(doc) });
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
