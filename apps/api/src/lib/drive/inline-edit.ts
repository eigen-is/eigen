// The server side of Drive's inline text editor. getEditableContent reads a text file for the editor:
// its whole text and the etag a save sends back. saveEditableContent writes the text a save sends as it
// is, guarded by that etag, and answers a conflict when the file changed since. The editor routes call
// both, on the owner's Drive or a SharedDrive.

import { isInlineEditable } from '@workspace/lib/constants';
import { DRIVE_TYPE_FILE } from '@workspace/lib/types';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { EditorSaveResult, FileEditorContent } from '@workspace/lib/types/file-kinds';
import { enforceMountQuota } from '../config/enforcement';
import { ApiError, computeEtag, StaleWriteError } from '../core';
import type { Mount } from '../mount';
import type { User } from '../user';
import type { DriveLike } from './get-drive';

export const MAX_INLINE_EDIT_SIZE = 5 * 1024 * 1024;

export async function getEditableContent(mount: Mount, path: DrivePath): Promise<FileEditorContent> {
    if (path.type !== DRIVE_TYPE_FILE) throw new ApiError(404, 'File not found');

    if (!isInlineEditable(path.mimeType, path.name)) {
        throw new ApiError(400, 'File type not supported for inline editing');
    }
    if (path.size > MAX_INLINE_EDIT_SIZE) throw new ApiError(413, 'File too large to edit');

    const bytes = await mount.readBytes(path.id);
    if (!bytes) throw new ApiError(404, 'File content not found');

    let content: string;
    try {
        // A leading byte order mark stays in the text, so a save writes it back.
        content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
        throw new ApiError(400, 'File contains invalid UTF-8 encoding');
    }
    return { content, etag: computeEtag(path) };
}

type EditorSave = { content: string; expectedEtag?: string; force?: boolean };

export async function saveEditableContent(
    drive: DriveLike,
    user: User,
    file: { ownerId: string; mountId: string; pathId: string },
    save: EditorSave,
): Promise<EditorSaveResult> {
    const { ownerId, mountId, pathId } = file;
    const { path } = await drive.resolveFile(mountId, pathId);
    if (!(await drive.canWrite(mountId, pathId, user))) throw new ApiError(403, 'No write permission');
    if (path.type !== DRIVE_TYPE_FILE) throw new ApiError(404, 'File not found');
    // The same gate as getEditableContent, or a writer could overwrite a binary, such as a container's data.db.
    if (!isInlineEditable(path.mimeType, path.name)) {
        throw new ApiError(400, 'File type not supported for inline editing');
    }
    const data = Buffer.from(save.content, 'utf-8');
    // The same cap as getEditableContent, or the next read of the file would refuse it.
    if (data.length > MAX_INLINE_EDIT_SIZE) throw new ApiError(413, 'File too large to edit');

    // Checked before the quota, so a stale save on a full mount is a conflict; the write checks again under the lock.
    const etag = computeEtag(path);
    if (!save.force && save.expectedEtag !== etag) return { conflict: true, currentEtag: etag };
    await enforceMountQuota(ownerId, mountId, data.length, path.size);
    try {
        const ifMatch = save.force ? undefined : save.expectedEtag;
        const written = await drive.writeFileContent(mountId, pathId, data, { user, ifMatch, event: 'edited' });
        return { conflict: false, etag: written.etag };
    } catch (e) {
        if (e instanceof StaleWriteError) return { conflict: true, currentEtag: e.currentEtag };
        throw e;
    }
}
