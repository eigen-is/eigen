// The hooks that change Drive, such as create, upload, copy, compress, move, rename and delete. A rename, move or
// delete shows in every cached list before it is sent, a new folder once it is answered, and then each joins the burst
// of its own stream echo, whose refetch puts back what failed. An upload or a copy refreshes its folder once answered. A
// selection goes through sendByDrive, one bulk call per drive: when only part of it goes through, the hook says which
// items did, so a dialog can retry the rest. A taken name gets no toast: the form that typed it says why.

import type { QueryClient, UseMutationResult } from '@tanstack/react-query';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { driveApi, getDriveAppUrl, openDocument } from '@workspace/lib/api';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DriveCopyResult, DrivePath, EigenDocType } from '@workspace/lib/types/drive';
import { EIGEN_DOC_TYPE_INFO, withEigenExtension } from '@workspace/lib/types/drive';
import type { DriveCopyDestination } from '@workspace/lib/types/drive-convert';
import { SSEventType } from '@workspace/lib/types/sse';
import { toast } from 'sonner';
import { AppError, BulkRefusalError, getErrorMessage, onMutationError } from '../../api-error';
import { useAuth } from '../../auth';
import { cancelAndPatch, failedMessage, inTurns } from '../../bulk';
import { invalidateCollabDocument } from '../../collab/hooks/keys';
import { CREATE_TIMEOUT_MS, createWithReconcile, fetchListingOnce } from '../reconcile-create';
import type { UploadOptions } from '../upload';
import { uploadFiles } from '../upload';
import {
    driveKeys,
    forgetPath,
    invalidateDriveChanged,
    invalidateItemCreated,
    invalidatePath,
    listsShowing,
    ownerKeys,
    patchDrivePaths,
} from './keys';
import { folderContentQueryConfig } from './reads';
import { toastLeftOut, zipLabel } from './use-download-paths';

const ITEMS = { one: 'The item', many: 'items' };

// The server's answer to a create or rename whose name a sibling has already.
export function isNameTaken(error: unknown): error is AppError {
    return error instanceof AppError && error.status === 409;
}

// A form that names an item shows a taken name under its field, so a toast would say it twice.
function toastUnlessNameTaken(error: unknown) {
    if (!isNameTaken(error)) onMutationError(error);
}

// Owner and mount come with each call, so one instance can create a folder in any drive. The folder has no id before
// the answer, so it shows in its parent once answered.
export function useCreateFolder() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    return useMutation({
        mutationFn: async ({
            ownerId,
            mountId,
            parentId,
            folderName,
        }: {
            ownerId: string;
            mountId: string;
            parentId: string;
            folderName: string;
        }) => {
            const response = await driveApi({ ownerId })({ mountId }).folder({ pathId: parentId }).post({ folderName });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: (folder, { ownerId, mountId, parentId }) => {
            invalidateDriveChanged(queryClient, user?.id ?? '', [
                { type: SSEventType.DRIVE_FOLDER_CREATED, path: folder },
            ]);
            const parent = driveKeys.folder(ownerId, mountId, parentId);
            return cancelAndPatch<DrivePath[]>(queryClient, { queryKey: parent, exact: true }, (rows) =>
                rows.some((row) => row.id === folder.id) ? undefined : [...rows, folder],
            );
        },
        onError: toastUnlessNameTaken,
    });
}

// An editor's one file, such as a pasted image, whose caller may draw its progress and cancel it.
export function useUploadFile(ownerId: string, mountId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({
            parentId,
            file,
            ...options
        }: { parentId: string; file: File } & UploadOptions): Promise<DrivePath> => {
            const [path] = await uploadFiles(ownerId, mountId, parentId, [file], options);
            return path;
        },
        onSuccess: (_data, variables) => invalidateItemCreated(queryClient, ownerId, mountId, variables.parentId),
        onError: (error, { signal }) => {
            if (!signal?.aborted) onMutationError(error);
        },
    });
}

// Drive's Upload files: the whole batch is one request, and the caller draws its progress and may cancel it.
export function useUploadFiles(): UseMutationResult<
    DrivePath[],
    unknown,
    { folder: DrivePath; files: readonly File[] } & UploadOptions
> {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ folder, files, ...options }) =>
            uploadFiles(folder.ownerId, folder.mountId, folder.id, files, options),
        onSuccess: (_data, { folder }) => invalidateItemCreated(queryClient, folder.ownerId, folder.mountId, folder.id),
        onError: (error, { signal }) => {
            if (!signal?.aborted) onMutationError(error);
        },
    });
}

// Thrown when only part of a batch went through, with what the writes returned (for a copy, the copies) and the
// items that failed, so a dialog retries only those.
export class PartialBatchError extends Error {
    public constructor(
        done: string,
        public readonly succeeded: readonly DrivePath[],
        public readonly failed: readonly DrivePath[],
        firstFailure: unknown,
    ) {
        const of = succeeded.length + failed.length;
        super(failedMessage(ITEMS, done, failed.length, of, getErrorMessage(firstFailure)), { cause: firstFailure });
        this.name = 'PartialBatchError';
    }
}

// One bulk call per drive in turns, the drives at once. When nothing went through, the server's own error says best
// what went wrong, and a retry sends everything again.
export async function sendByDrive(
    done: string,
    items: readonly DrivePath[],
    send: (ids: string[], first: DrivePath) => Promise<BulkResult | DriveCopyResult>,
    refresh?: (succeeded: readonly DrivePath[]) => void,
    groupOf: (item: DrivePath) => string = (item) => `${item.ownerId}/${item.mountId}`,
): Promise<DrivePath[]> {
    const succeeded: DrivePath[] = [];
    // By path id, which is unique across drives.
    const errors = new Map<string, unknown>();
    await Promise.all(
        [...Map.groupBy(items, groupOf).values()].map(async (group) => {
            try {
                const { failed } = await inTurns(group, async (turn) => {
                    const result = await send(
                        turn.map(({ id }) => id),
                        turn[0],
                    );
                    const refused = new Set(result.failed.map(({ id }) => id));
                    succeeded.push(...('copies' in result ? result.copies : turn.filter(({ id }) => !refused.has(id))));
                    return result;
                });
                for (const { id, message } of failed) errors.set(id, new BulkRefusalError(message));
            } catch (error) {
                for (const { id } of group) errors.set(id, error);
            }
        }),
    );
    refresh?.(succeeded);
    const failed = items.filter(({ id }) => errors.has(id));
    if (failed.length === 0) return succeeded;
    const firstFailure = errors.get(failed[0].id);
    if (succeeded.length === 0) throw firstFailure;
    throw new PartialBatchError(done, succeeded, failed, firstFailure);
}

// Each path names its own owner and mount, so a selection from several drives reaches each home. An
// aggregate filter view, for example, lists other owners' items.
export function useDeletePaths(): UseMutationResult<DrivePath[], unknown, readonly DrivePath[]> {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const viewerId = user?.id ?? '';
    return useMutation({
        mutationKey: driveKeys.owner(viewerId),
        mutationFn: (paths) =>
            sendByDrive(
                'deleted',
                paths,
                async (ids, { ownerId, mountId }) => {
                    const response = await driveApi({ ownerId })({ mountId }).path.delete.post({ ids });
                    if (response.error) throw new AppError(response);
                    return response.data;
                },
                (deleted) => {
                    for (const path of deleted) forgetPath(queryClient, path.ownerId, path.mountId, path.id);
                },
            ),
        onMutate: (paths) => patchDrivePaths(queryClient, listsShowing(viewerId, paths), paths, 'remove'),
        onSettled: (_data, _error, paths) =>
            invalidateDriveChanged(
                queryClient,
                viewerId,
                paths.map((path) => ({ type: SSEventType.DRIVE_PATH_TRASHED, path })),
            ),
        onError: onMutationError,
    });
}

// A move stays inside one drive, so the target folder is looked up in each item's own.
export function useMovePaths(): UseMutationResult<
    DrivePath[],
    unknown,
    { paths: readonly DrivePath[]; targetParentId: string }
> {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const viewerId = user?.id ?? '';
    return useMutation({
        mutationKey: driveKeys.owner(viewerId),
        mutationFn: ({ paths, targetParentId }) =>
            sendByDrive('moved', paths, async (ids, { ownerId, mountId }) => {
                const response = await driveApi({ ownerId })({ mountId }).path.move.put({ ids, targetParentId });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: ({ paths, targetParentId }) =>
            patchDrivePaths(queryClient, ownerKeys(paths, driveKeys.folders), paths, 'remove', {
                parentId: targetParentId,
            }),
        onSettled: (_data, _error, { paths, targetParentId }) =>
            invalidateDriveChanged(
                queryClient,
                viewerId,
                paths.map((path) => ({
                    type: SSEventType.DRIVE_PATH_MOVED,
                    path: { ...path, parentId: targetParentId },
                })),
            ),
        onError: (error, { paths }) => {
            onMutationError(error);
            for (const path of paths) invalidatePath(queryClient, path.ownerId, path.mountId, path.id);
        },
    });
}

// Each copy lands beside its original, as Make a copy does.
export function useDuplicatePaths(): UseMutationResult<DrivePath[], unknown, readonly DrivePath[]> {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: (sources) => copyEach(queryClient, sources, besideOriginal),
        onError: onMutationError,
    });
}

// The items sit in one folder, as the Compress row offers no others, and the zip lands there. It can take minutes, so a
// toast stays until it is done.
export function useCompressPaths() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (items: readonly DrivePath[]) => {
            const [{ ownerId, mountId }] = items;
            const ids = items.map((item) => item.id);
            const response = await driveApi({ ownerId })({ mountId }).path.compress.post({ ids });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onMutate: (items) => {
            const running = toast.loading(`Compressing ${zipLabel(items)}`);
            toastLeftOut(items);
            return running;
        },
        onSuccess: (zip, _items, running) => {
            toast.success(`"${zip.name}" created`, { id: running });
            invalidateItemCreated(queryClient, zip.ownerId, zip.mountId, zip.parentId, zip.mimeType);
        },
        onError: (error, _items, running) => {
            toast.dismiss(running);
            onMutationError(error);
        },
    });
}

// Every item goes into one folder, and the toast offers to open it.
export function useCopyToFolder() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ items, ...target }: { items: readonly DrivePath[] } & DriveCopyDestination) =>
            copyEach(queryClient, items, () => target),
        onSuccess: (copied, { targetOwnerId, targetMountId, targetParentId }) => {
            toast.success(copied.length === 1 ? '1 item copied' : `${copied.length} items copied`, {
                action: {
                    label: 'Open folder',
                    onClick: () => {
                        window.location.href = getDriveAppUrl(`fs/${targetOwnerId}/${targetMountId}/${targetParentId}`);
                    },
                },
            });
        },
        onError: onMutationError,
    });
}

// An open document's Make a copy. The user stays in the original, so the toast offers to open the copy.
export function useMakeCopy() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (source: DrivePath) => {
            const [copy] = await copyEach(queryClient, [source], besideOriginal);
            return copy;
        },
        onSuccess: (copy) => {
            toast.success('Copy made', { action: { label: 'Open', onClick: () => openDocument(copy) } });
        },
        onError: onMutationError,
    });
}

// Copies files into the media folder of a document or a chat. After a partial failure the toast says so and
// the copies that landed come back, so the editor can still insert them.
export function useCopyToMediaFolder(ownerId: string, mountId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ paths, mediaFolderId }: { paths: readonly DrivePath[]; mediaFolderId: string }) => {
            const target = { targetOwnerId: ownerId, targetMountId: mountId, targetParentId: mediaFolderId };
            return copyEach(queryClient, paths, () => target).catch((error: unknown) => {
                if (!(error instanceof PartialBatchError)) throw error;
                onMutationError(error);
                return error.succeeded;
            });
        },
        onError: onMutationError,
    });
}

// The burst refetches the listings but not the path's own detail, so a refused rename refetches that at once.
export function useRenamePath(): UseMutationResult<void, unknown, { path: DrivePath; newName: string }> {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const viewerId = user?.id ?? '';
    return useMutation({
        mutationKey: driveKeys.owner(viewerId),
        mutationFn: async ({ path, newName }) => {
            const response = await driveApi({ ownerId: path.ownerId })({ mountId: path.mountId })
                .path({ pathId: path.id })
                .rename.put({ newName });
            if (response.error) throw new AppError(response);
        },
        onMutate: ({ path, newName }) =>
            patchDrivePaths(queryClient, listsShowing(viewerId, [path]), [path], { name: newName }),
        onSettled: (_data, _error, { path }) => {
            invalidateCollabDocument(queryClient, path.ownerId, path.mountId, path.id);
            invalidateDriveChanged(queryClient, viewerId, [{ type: SSEventType.DRIVE_PATH_RENAMED, path }]);
        },
        onError: (error, { path }) => {
            toastUnlessNameTaken(error);
            invalidatePath(queryClient, path.ownerId, path.mountId, path.id);
        },
    });
}

// The create waits CREATE_TIMEOUT_MS. Then it reads the parent listing, so an item that slow storage did
// store is not reported as a failure.
export function useCreateDriveItem(type: EigenDocType) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({
            ownerId,
            mountId,
            parentId,
            fileName,
        }: {
            ownerId: string;
            mountId: string;
            parentId: string;
            fileName: string;
        }): Promise<DrivePath> =>
            createWithReconcile({
                create: async () => {
                    const response = await driveApi({ ownerId })({ mountId })
                        .folder({ pathId: parentId })
                        .create({ type })
                        .post({ fileName }, { fetch: { signal: AbortSignal.timeout(CREATE_TIMEOUT_MS) } });
                    if (response.error) throw new AppError(response);
                    return response.data;
                },
                listFolder: () => fetchListingOnce(queryClient, folderContentQueryConfig(ownerId, mountId, parentId)),
                expectedName: withEigenExtension(fileName, type),
            }),
        onSuccess: (_data, variables) =>
            invalidateItemCreated(
                queryClient,
                variables.ownerId,
                variables.mountId,
                variables.parentId,
                EIGEN_DOC_TYPE_INFO[type].mime,
            ),
        onError: toastUnlessNameTaken,
    });
}

// The server gives each copy into one folder its own free name, however many arrive together. One call copies into
// one folder, so the sources go by drive and by target.
function copyEach(
    queryClient: QueryClient,
    sources: readonly DrivePath[],
    targetOf: (source: DrivePath) => DriveCopyDestination,
): Promise<DrivePath[]> {
    return sendByDrive(
        'copied',
        sources,
        async (ids, source) => {
            const response = await driveApi({ ownerId: source.ownerId })({ mountId: source.mountId }).path.copy.post({
                ids,
                ...targetOf(source),
            });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        (copied) => {
            // One refresh per folder that got copies, however many landed in it.
            const folders = new Map(copied.map((path) => [`${path.ownerId}/${path.mountId}/${path.parentId}`, path]));
            for (const path of folders.values()) {
                invalidateItemCreated(queryClient, path.ownerId, path.mountId, path.parentId, path.mimeType);
            }
        },
        (source) => JSON.stringify([source.ownerId, source.mountId, targetOf(source)]),
    );
}

function besideOriginal(source: DrivePath): DriveCopyDestination {
    if (!source.parentId) throw new Error('A root has no folder to hold its copy');
    return {
        targetOwnerId: source.ownerId,
        targetMountId: source.mountId,
        targetParentId: source.parentId,
    };
}
