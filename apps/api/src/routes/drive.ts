// The Drive HTTP routes for the tree itself: a mount's root, listing a folder, creating, uploading, downloading,
// copying, compressing, renaming, moving and deleting, a document's versions and the trash. A route may serve another
// owner's drive, such as a team drive or a path shared with the user, so it gets its drive from getSharedDrive, which
// checks the access, and never compares ownerId with user.id itself. A few reads also answer a visitor without a login.
// Listings across a drive, sharing and file contents such as previews have route files of their own.

import { MAX_BULK_IDS } from '@workspace/lib/constants/bulk';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DriveCopyResult, DrivePath } from '@workspace/lib/types/drive';
import type { Snapshot } from '@workspace/lib/types/versioning';
import { Elysia, t } from 'elysia';
import { getUploadMaxSize } from '../lib/config/enforcement';
import { ApiError } from '../lib/core';
import { getReadDrive, getSharedDrive } from '../lib/drive';
import { serveFile } from '../lib/drive/serve-file';
import { compressPaths, serveZip } from '../lib/drive/zip-download';
import { SNAPSHOT_NAME_FORMAT } from '../lib/versioning/timestamp';
import { betterAuth } from './auth';
import { bulkIdsSchema, eigenDocTypeSchema, idSchema } from './shared-schemas';

export const driveRouter = new Elysia({ name: 'drive' })
    .use(betterAuth)
    .get(
        '/drive/:ownerId/:mountId/root',
        async ({ params, user }): Promise<DrivePath | null> => {
            const drive = await getSharedDrive(params.ownerId, user);
            return await drive.getRootFolder(params.mountId);
        },
        { auth: true },
    )
    .get(
        '/drive/:ownerId/:mountId/folder/:pathId',
        async ({ params, user }): Promise<DrivePath[]> => {
            const drive = await getReadDrive(params.ownerId, user);
            return await drive.getFolderContents(params.mountId, params.pathId);
        },
        { linkAuth: true },
    )
    .post(
        '/drive/:ownerId/:mountId/folder/:pathId',
        async ({ params, body, user }): Promise<DrivePath> => {
            const drive = await getSharedDrive(params.ownerId, user);
            return await drive.createFolder(params.mountId, params.pathId, body.folderName, user);
        },
        {
            body: t.Object({ folderName: t.String() }),
            auth: true,
        },
    )
    .post(
        '/drive/:ownerId/:mountId/folder/:pathId/create/:type',
        async ({ params, body, user }): Promise<DrivePath> => {
            const drive = await getSharedDrive(params.ownerId, user);
            return await drive.create(params.mountId, params.pathId, body.fileName, params.type, user);
        },
        {
            body: t.Object({ fileName: t.String() }),
            params: t.Object({
                ownerId: t.String(),
                mountId: t.String(),
                pathId: t.String(),
                type: eigenDocTypeSchema,
            }),
            auth: true,
        },
    )
    .get(
        '/drive/:ownerId/:mountId/file/:pathId',
        async ({ params, user }): Promise<DrivePath | null> => {
            const drive = await getSharedDrive(params.ownerId, user);
            return await drive.getPath(params.mountId, params.pathId);
        },
        { auth: true },
    )
    .post(
        '/drive/:ownerId/:mountId/file/:pathId',
        async ({ params, request, user }): Promise<DrivePath[]> => {
            const drive = await getSharedDrive(params.ownerId, user);
            // Checked before the hold, so a user who may not write never holds another owner's home. A
            // refusal resolves the folder first, so a missing one answers 404 to its owner and 403 to others.
            if (!(await drive.canWrite(params.mountId, params.pathId, user))) {
                await drive.resolveFile(params.mountId, params.pathId);
                throw new ApiError(403, 'No write permission');
            }
            return await drive.withHomeHeld(async () => {
                const maxSize = await getUploadMaxSize(params.ownerId, params.mountId);
                return await drive.uploadFiles(params.mountId, params.pathId, request, maxSize, user);
            });
        },
        { auth: true, parse: 'none' },
    )
    .get(
        '/drive/:ownerId/:mountId/file/:pathId/download',
        async ({ params, request, user }): Promise<Response> => {
            const drive = await getReadDrive(params.ownerId, user);
            const { mount, path } = await drive.resolveFile(params.mountId, params.pathId);
            return serveFile(
                mount,
                path,
                'attachment',
                request.headers.get('range'),
                request.headers.get('if-none-match'),
            );
        },
        { linkAuth: true },
    )
    .post(
        '/drive/:ownerId/:mountId/path/download',
        async ({ params, body, user, session }): Promise<Response> => {
            const drive = await getReadDrive(params.ownerId, user);
            return serveZip(drive, params.mountId, body.ids, session?.id ?? null);
        },
        {
            // The browser submits a form, so it saves the answer straight to disk, and the ids are one field with commas.
            body: t.Object({ ids: t.ArrayQuery(idSchema, { minItems: 1, maxItems: MAX_BULK_IDS }) }),
            linkAuth: true,
        },
    )
    .post(
        '/drive/:ownerId/:mountId/path/copy',
        async ({ params, body, request, user, server }): Promise<DriveCopyResult> => {
            server?.timeout(request, 0);
            const sourceDrive = await getSharedDrive(params.ownerId, user);
            const drive = await getSharedDrive(body.targetOwnerId, user);
            const to = { drive, mountId: body.targetMountId, parentId: body.targetParentId };
            return await sourceDrive.copyPaths(params.mountId, body.ids, to, user);
        },
        {
            body: t.Object({
                ids: bulkIdsSchema,
                targetOwnerId: idSchema,
                targetMountId: idSchema,
                targetParentId: idSchema,
            }),
            auth: true,
        },
    )
    .post(
        '/drive/:ownerId/:mountId/path/compress',
        async ({ params, body, request, user, session, server }): Promise<DrivePath> => {
            server?.timeout(request, 0);
            const drive = await getSharedDrive(params.ownerId, user);
            return await compressPaths(drive, params.mountId, body.ids, user, session.id);
        },
        { body: t.Object({ ids: bulkIdsSchema }), auth: true },
    )
    .get(
        '/drive/:ownerId/:mountId/file/:pathId/versions',
        async ({ params, user }): Promise<Snapshot[]> => {
            const drive = await getSharedDrive(params.ownerId, user);
            return drive.listVersions(params.mountId, params.pathId);
        },
        { auth: true },
    )
    .delete(
        '/drive/:ownerId/:mountId/file/:pathId/versions',
        async ({ params, user }): Promise<{ success: boolean }> => {
            const drive = await getSharedDrive(params.ownerId, user);
            await drive.deleteVersions(params.mountId, params.pathId, user);
            return { success: true };
        },
        { auth: true },
    )
    .post(
        '/drive/:ownerId/:mountId/file/:pathId/versions/save',
        async ({ params, user }): Promise<Snapshot> => {
            const drive = await getSharedDrive(params.ownerId, user);
            return drive.saveVersion(params.mountId, params.pathId);
        },
        { auth: true },
    )
    .post(
        '/drive/:ownerId/:mountId/file/:pathId/versions/:snapshotName/restore',
        async ({ params, user }): Promise<{ success: boolean }> => {
            const drive = await getSharedDrive(params.ownerId, user);
            await drive.restoreContainer(params.mountId, params.pathId, params.snapshotName, user);
            return { success: true };
        },
        // The snapshot name must have the shape of a snapshot file name, so a bogus one answers 422 here
        // and not 404 deep down.
        {
            auth: true,
            params: t.Object({
                ownerId: t.String(),
                mountId: t.String(),
                pathId: t.String(),
                snapshotName: t.String({ pattern: SNAPSHOT_NAME_FORMAT.source }),
            }),
        },
    )
    .get(
        '/drive/:ownerId/:mountId/path/:pathId',
        async ({ params, user }): Promise<DrivePath | null> => {
            const drive = await getReadDrive(params.ownerId, user);
            return await drive.getPath(params.mountId, params.pathId);
        },
        { linkAuth: true },
    )
    .post(
        '/drive/:ownerId/:mountId/path/delete',
        async ({ params, body, request, user, server }): Promise<BulkResult> => {
            server?.timeout(request, 0);
            const drive = await getSharedDrive(params.ownerId, user);
            return await drive.deletePaths(params.mountId, body.ids, user);
        },
        { body: t.Object({ ids: bulkIdsSchema }), auth: true },
    )
    .put(
        '/drive/:ownerId/:mountId/path/:pathId/rename',
        async ({ params, body, user }): Promise<{ success: boolean }> => {
            const drive = await getSharedDrive(params.ownerId, user);
            await drive.renamePath(params.mountId, params.pathId, body.newName, user);
            return { success: true };
        },
        {
            body: t.Object({ newName: t.String() }),
            auth: true,
        },
    )
    .put(
        '/drive/:ownerId/:mountId/path/move',
        async ({ params, body, request, user, server }): Promise<BulkResult> => {
            server?.timeout(request, 0);
            const drive = await getSharedDrive(params.ownerId, user);
            return await drive.movePaths(params.mountId, body.ids, body.targetParentId, user);
        },
        { body: t.Object({ ids: bulkIdsSchema, targetParentId: idSchema }), auth: true },
    )
    .get(
        '/drive/:ownerId/:mountId/path/:pathId/breadcrumb',
        async ({ params, user }): Promise<DrivePath[]> => {
            const drive = await getReadDrive(params.ownerId, user);
            return await drive.breadCrumb(params.mountId, params.pathId);
        },
        { linkAuth: true },
    )
    .get(
        '/drive/:ownerId/:mountId/trash',
        async ({ params, user }): Promise<DrivePath[]> => {
            const drive = await getSharedDrive(params.ownerId, user);
            return await drive.listTrash(params.mountId);
        },
        { auth: true },
    )
    .post(
        '/drive/:ownerId/:mountId/trash/restore',
        async ({ params, body, request, user, server }): Promise<BulkResult> => {
            server?.timeout(request, 0);
            const drive = await getSharedDrive(params.ownerId, user);
            return await drive.restorePaths(params.mountId, body.ids, user);
        },
        { body: t.Object({ ids: bulkIdsSchema }), auth: true },
    )
    .post(
        '/drive/:ownerId/:mountId/trash/delete',
        async ({ params, body, request, user, server }): Promise<BulkResult> => {
            server?.timeout(request, 0);
            const drive = await getSharedDrive(params.ownerId, user);
            return await drive.permanentlyDeletePaths(params.mountId, body.ids, user);
        },
        { body: t.Object({ ids: bulkIdsSchema }), auth: true },
    )
    .post(
        '/drive/:ownerId/:mountId/trash/empty',
        async ({ params, request, user, server }): Promise<{ success: boolean }> => {
            server?.timeout(request, 0);
            const drive = await getSharedDrive(params.ownerId, user);
            await drive.emptyTrash(params.mountId, user);
            return { success: true };
        },
        { auth: true },
    );
