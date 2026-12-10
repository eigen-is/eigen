// Puts a document back to one of its saved versions. Drive.restoreContainer calls it when a user
// picks a version in the history panel. It first saves the current state as a version of its own. A
// collab document then takes the old state in place, so connected editors follow without a reload. A
// workbook takes the version as one book of a new generation, which replaces its snapshot and its log, or
// answers 409 when the workbook changed while the book was built. A chat, or a document whose data.db is
// gone or unreadable, gets the version's bytes in place of its data.db instead.

import { batchLog, readSheetsSnapshotJson, writeBookSnapshot } from '@workspace/lib/sheets';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_TYPE_SHEETS, isCollabType } from '@workspace/lib/types/drive';
import * as Y from 'yjs';
import { readYjsStateFromFile } from '../collab/yjs-loader';
import { ApiError } from '../core';
import { resetSheetsCompactionFailures } from '../document/sheets-compaction';
import { runSheetsRestore } from '../document/transform/run-transform';
import type { Drive } from '../drive';
import type { Mount } from '../mount/mount';
import { dropPreviews } from '../preview/preview-cache';
import { DEFAULT_RETENTION } from './retention';
import { replaceContainerDataDb, snapshotContainerDataDb } from './snapshot';
import { VERSIONS_FOLDER_NAME } from './versions-folder';

export async function restoreContainer(
    drive: Drive,
    mount: Mount,
    container: DrivePath,
    snapshotName: string,
): Promise<void> {
    const versions = await mount.getChildByName(container.id, VERSIONS_FOLDER_NAME);
    if (!versions) throw new ApiError(404, 'No versions folder');
    const target = await mount.getChildByName(versions.id, snapshotName);
    if (!target) throw new ApiError(404, `Snapshot ${snapshotName} not found`);

    // The version is copied to a temp file of this restore's own before the current state is saved, since
    // that save prunes old versions. The copy is the raw bytes, which no database open migrates or caches.
    const tempId = crypto.randomUUID();
    const tempPath = await mount.downloadToTemp(target.id, tempId);
    // Whether the document was open is read before anything here opens it.
    const wasOpen = drive.hasCollabDocument(mount.id, container.id);
    try {
        // Read before the pre-restore snapshot, so a version that cannot be restored changes nothing.
        const state = isCollabType(container.type)
            ? readYjsStateFromFile(tempPath, { label: `restore:${target.name}` })
            : null;
        // A workbook's book is built first too: a version no book loads from answers 409 here. `base` is the live
        // snapshot the book replaces, which a gone data.db, with no live document, does not have.
        let book: { snapshot: string; base: string | undefined } | null = null;
        if (state && container.type === DRIVE_TYPE_SHEETS) {
            const version = new Y.Doc();
            try {
                Y.applyUpdate(version, state);
                const open = await drive.getCollabDocument(mount.id, container.id).catch(whenGone(null));
                const base = open ? readSheetsSnapshotJson(open.doc) : undefined;
                const snapshot = await runSheetsRestore(
                    base,
                    readSheetsSnapshotJson(version),
                    batchLog(version).toArray(),
                );
                book = { snapshot, base };
            } finally {
                version.destroy();
            }
        }
        const gone = await snapshotContainerDataDb(mount, container.id, DEFAULT_RETENTION).then(
            () => false,
            whenGone(true),
        );
        const live =
            !gone && state ? await drive.getCollabDocument(mount.id, container.id).catch(whenGone(null)) : null;
        if (live && state) {
            // The old state goes in as one change, which the document saves to data.db and sends to every
            // connected editor.
            if (book === null) {
                live.applySnapshotState(state);
            } else {
                // The one way a workbook's state is replaced: the book whole, and the log emptied with it, only over
                // the snapshot the book was built on. Another restore's write since makes this one stale.
                if (!writeBookSnapshot(live.doc, book.snapshot, book.base, null)) {
                    throw new ApiError(409, 'The workbook changed during the restore');
                }
                resetSheetsCompactionFailures(container);
            }
        } else {
            // A chat, or a gone or unreadable data.db, gets the bytes of the version written over data.db.
            await replaceContainerDataDb(mount, container.id, tempPath);
            await dropPreviews(mount.previewsDir, container.id);
        }
    } finally {
        // A document this restore opened, with nobody connected, closes again whatever the outcome, with no final
        // version: a restore saved the state before it already, and a refused one changed nothing.
        if (!wasOpen && drive.hasCollabDocument(mount.id, container.id)) {
            const live = await drive.getCollabDocument(mount.id, container.id);
            if (live.connectionCount === 0) {
                await drive.closeCollabDocument(mount.id, container.id, { skipFinalSnapshot: true });
            }
        }
        await mount.cleanupTemp(tempId);
    }
}

// A 410 means data.db is gone, after the temp and staged copies were checked too, so there are no bytes to save
// first. From an open it can also mean data.db holds a blob no open reads, which the version saved first keeps.
// Either way there is no live document to read or update.
function whenGone<T>(value: T): (error: unknown) => T {
    return (error) => {
        if (!(error instanceof ApiError && error.status === 410)) throw error;
        return value;
    };
}
