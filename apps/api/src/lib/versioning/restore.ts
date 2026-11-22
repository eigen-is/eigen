// Puts a document back to one of its saved versions. Drive.restoreContainer calls it when a user
// picks a version in the history panel. It first saves the current state as a version of its own. An
// open document then takes the old state in place, so connected editors follow without a reload. A
// workbook takes the version as one book of a new generation, which replaces its snapshot and its log.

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
import type { RetentionPolicy } from './retention';
import { DEFAULT_RETENTION } from './retention';
import { VERSIONS_FOLDER_NAME } from './versions-folder';

export async function restoreContainer(
    drive: Drive,
    mount: Mount,
    container: DrivePath,
    snapshotName: string,
    policy: RetentionPolicy = DEFAULT_RETENTION,
): Promise<void> {
    const versions = await mount.getChildByName(container.id, VERSIONS_FOLDER_NAME);
    if (!versions) throw new ApiError(404, 'No versions folder');
    const target = await mount.getChildByName(versions.id, snapshotName);
    if (!target) throw new ApiError(404, `Snapshot ${snapshotName} not found`);

    // The version is copied to a temp file before the current state is saved. Saving prunes old
    // versions, and it could prune the very version this restores. The copy reads the raw bytes,
    // because Mount.withDatabase would migrate and cache a version that must never change. Each step
    // takes the container lock on its own, and no lock is held from one step to the next. Every
    // restore gets its own temp file, so one restore's cleanup can't delete the file another still reads.
    const tempId = crypto.randomUUID();
    const tempPath = await mount.downloadToTemp(target.id, tempId);
    try {
        // Read before the pre-restore snapshot, so a version that cannot be restored changes nothing.
        const state = isCollabType(container.type)
            ? readYjsStateFromFile(tempPath, { label: `restore:${target.name}` })
            : null;
        // Whether the document was open is read before anything here opens it.
        const wasOpen = drive.hasCollabDocument(mount.id, container.id);
        // A workbook's book is built first too: a version no book loads from answers 409 here.
        const book =
            state && container.type === DRIVE_TYPE_SHEETS ? await versionBook(drive, mount, container.id, state) : null;
        const gone = await mount.snapshotContainerDataDb(container.id, policy).then(() => false, whenGone(true));
        if (!gone && state) {
            // getCollabDocument opens the document when nobody has it open. The old state goes in as one
            // change, which the document saves to data.db and sends to every connected editor. An editor
            // that is offline catches up when it next syncs.
            const live = await drive.getCollabDocument(mount.id, container.id);
            if (book === null) {
                live.applySnapshotState(state);
            } else {
                // The one way a workbook's state is replaced: the book whole, and the log emptied with it.
                writeBookSnapshot(live.doc, book, null);
                resetSheetsCompactionFailures(container);
            }
            // A document this restore opened, with nobody connected, closes again so it doesn't leak. One
            // that was already open stays with its editors. No final version is saved, because the restore
            // saved the state before it already.
            if (!wasOpen && live.connectionCount === 0) {
                await drive.closeCollabDocument(mount.id, container.id, { skipFinalSnapshot: true });
            }
        } else {
            // A chat, or a gone data.db, gets the bytes of the version written over data.db.
            await mount.replaceContainerDataDb(container.id, tempPath);
        }
    } finally {
        await mount.cleanupTemp(tempId);
    }
}

// A 410 means data.db is gone, after the temp and staged copies were checked too. Then there are no
// bytes to save first and no live document to read or update.
function whenGone<T>(value: T): (error: unknown) => T {
    return (error) => {
        if (!(error instanceof ApiError && error.status === 410)) throw error;
        return value;
    };
}

// The snapshot text of the version's book as the workbook's next generation, which the live document's
// snapshot says. It is built in the transform process, from the version's snapshot and its whole log.
async function versionBook(drive: Drive, mount: Mount, containerId: string, state: Uint8Array): Promise<string> {
    const version = new Y.Doc();
    try {
        Y.applyUpdate(version, state);
        const live = await drive.getCollabDocument(mount.id, containerId).catch(whenGone(null));
        return await runSheetsRestore(
            live ? readSheetsSnapshotJson(live.doc) : undefined,
            readSheetsSnapshotJson(version),
            batchLog(version).toArray(),
        );
    } finally {
        version.destroy();
    }
}
