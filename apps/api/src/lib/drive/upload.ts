// The last steps of a write of a file's bytes, such as an upload, an attachment saved from mail or an overwrite. The
// bytes wait in a temp file of the mount: commitFromTemp runs the commit, and thumbnailInBackground then makes the
// thumbnail from that file and removes it. A rename that gives a file a new type remakes its thumbnail the same way.
// finalizeNamedUpload is the commit of a new file: its row, a word to open tabs and the history row.
// finalizeUpload is that commit under a free name, for a create that may not refuse a taken one.

import type { DrivePath } from '@workspace/lib/types/drive';
import { SSEventType } from '@workspace/lib/types/sse';
import { cleanMediaType } from '../core/http';
import type { Mount } from '../mount';
import { cleanName } from '../mount/names';
import { saveThumbnail } from '../shared/thumbnails';
import type { User } from '../user';
import type { Drive } from './drive';
import { folderIn, withFreeName } from './naming';

// `commit` writes the temp file when its caller has not yet and puts the bytes in the tree. No caller removes the temp
// file: a failed commit does here, then the thumbnail job.
export async function commitFromTemp(
    drive: Drive,
    mount: Mount,
    tempId: string,
    commit: () => Promise<DrivePath>,
): Promise<DrivePath> {
    const file = await commit().catch(async (e: unknown) => {
        await mount.cleanupTemp(tempId);
        throw e;
    });
    thumbnailInBackground(drive, mount, file, tempId, async () => mount.getTempPath(tempId));
    return file;
}

// `source` gives the temp file's path, and fills it first when the bytes are not there yet, such as by a download.
export function thumbnailInBackground(
    drive: Drive,
    mount: Mount,
    file: DrivePath,
    tempId: string,
    source: () => Promise<string>,
): void {
    const { signal } = mount.downloads;
    mount.runInBackground(`thumbnail of ${file.id}`, async () => {
        try {
            if (file.size === 0) return;
            const tempPath = await source();
            const thumbnail = await saveThumbnail(mount.thumbsDir, file.id, tempPath, file.mimeType, file.name, signal);
            if (!thumbnail) return;
            const current = await mount.getPath(file.id);
            if (!current) return;
            const updated = await mount.updatePath(file.id, {
                thumbnail: thumbnail.fileName,
                details: {
                    ...current.details,
                    width: thumbnail.width,
                    height: thumbnail.height,
                    ...(thumbnail.duration !== undefined && { duration: thumbnail.duration }),
                },
            });
            drive.emit(SSEventType.DRIVE_FILE_UPLOADED, updated);
        } catch (error) {
            // A closing mount drops the thumbnails still queued for a Worker, so the close waits only for those that run.
            if (error !== signal.reason) throw error;
        } finally {
            await mount.cleanupTemp(tempId);
        }
    });
}

type StagedFile = {
    parentId: string;
    name: string;
    mimeType: string;
    size: number;
    hash: string;
    tempId: string;
    user: User;
};

// The file keeps the name it came with beside the free one: inside a document nobody sees the stored name, so
// an attachment shows and downloads under this one.
export async function finalizeUpload(drive: Drive, mount: Mount, file: StagedFile): Promise<DrivePath> {
    const originalName = cleanName(file.name);
    return withFreeName(folderIn(mount, file.parentId), originalName, (name) =>
        finalizeNamedUpload(drive, mount, { ...file, name }, originalName),
    );
}

// A WebDAV URL names one file, so its create never picks another name: on a taken one the mount's 409 stands.
// It tells no watcher, so an upload of many files can notify them once.
export async function finalizeNamedUpload(
    drive: Drive,
    mount: Mount,
    file: StagedFile,
    originalName?: string,
): Promise<DrivePath> {
    const { parentId, name, mimeType, size, hash, tempId, user } = file;
    // The type is the client's or the sender's word, and every served file is judged by it.
    const pathId = await mount.createFileFromTemp(parentId, name, cleanMediaType(mimeType), size, hash, tempId);
    const uploaded = originalName
        ? await mount.updatePath(pathId, { details: { originalName } })
        : await mount.getActivePath(pathId);
    drive.emit(SSEventType.DRIVE_FILE_UPLOADED, uploaded);
    mount.history.record({ pathId, eventType: 'uploaded', actor: user, details: { size: uploaded.size } });
    return uploaded;
}
