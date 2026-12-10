// The hooks behind Drive's Trash page and the sidebar's count: what was deleted from every drive the viewer
// owns or co-owns, the names of those whose trash failed to load, and restoring, permanently deleting or
// emptying it. A trashed item names its own owner and mount, so each write reaches the drive it came from. A
// restore or permanent delete takes the items out of the trash before it is sent, and once answered joins the
// burst of its own stream echo. Several items go through sendByDrive, one call per drive, so a dialog can retry
// only the ones that failed.

import type { UseMutationResult } from '@tanstack/react-query';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { driveApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { SSEventType } from '@workspace/lib/types/sse';
import { AppError, onMutationError } from '../../api-error';
import { useAuth } from '../../auth';
import { useMyTeams } from '../../home';
import { driveKeys, forgetPath, invalidateDriveChanged, invalidateTrash, ownerKeys, patchDrivePaths } from './keys';
import { useMounts } from './reads';
import { sendByDrive } from './writes';

// One list per drive the viewer may restore from: each of their own mounts and each mount of their teams.
export function useTrash(viewerId: string): {
    items: readonly DrivePath[];
    failedDrives: readonly string[];
    isLoading: boolean;
    error: Error | null;
} {
    const mounts = useMounts(viewerId);
    const teams = useMyTeams();
    const drives = [
        ...(mounts.data ?? []).map((mount) => ({ ownerId: viewerId, mountId: mount.id, name: mount.name })),
        ...(teams.data ?? []).flatMap((team) =>
            team.mounts.map((mount) => ({ ownerId: teamOwnerId(team.id), mountId: mount.id, name: mount.name })),
        ),
    ];
    const lists = useQueries({
        queries: drives.map(({ ownerId, mountId }) => ({
            queryKey: driveKeys.trashList(ownerId, mountId),
            queryFn: async () => {
                const response = await driveApi({ ownerId })({ mountId }).trash.get();
                if (response.error) throw new AppError(response);
                return response.data;
            },
            enabled: !!viewerId,
            staleTime: STALE_TIME.FIVE_MINUTES,
        })),
        // A drive whose trash fails to load is left out and named, so the others still list.
        combine: (results) => ({
            items: results.flatMap((result) => result.data ?? []),
            failedDrives: results.flatMap((result, index) => (result.error ? [drives[index].name] : [])),
            isLoading: results.some((result) => result.isLoading),
            error: results.every((result) => result.error) ? (results[0]?.error ?? null) : null,
        }),
    });
    // Without the teams there are no team drives to name, so they are named together.
    const failedDrives = teams.error ? [...lists.failedDrives, 'your team drives'] : lists.failedDrives;
    return {
        items: lists.items,
        failedDrives,
        isLoading: mounts.isLoading || teams.isLoading || lists.isLoading,
        error: mounts.error ?? lists.error,
    };
}

export function useRestorePaths(): UseMutationResult<DrivePath[], unknown, readonly DrivePath[]> {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const viewerId = user?.id ?? '';
    return useMutation({
        mutationKey: driveKeys.owner(viewerId),
        mutationFn: (paths) =>
            sendByDrive('restored', paths, async (ids, { ownerId, mountId }) => {
                const response = await driveApi({ ownerId })({ mountId }).trash.restore.post({ ids });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: (paths) => patchDrivePaths(queryClient, ownerKeys(paths, driveKeys.trash), paths, 'remove'),
        onSettled: (_data, _error, paths) =>
            invalidateDriveChanged(
                queryClient,
                viewerId,
                paths.map((path) => ({ type: SSEventType.DRIVE_PATH_RESTORED, path })),
            ),
        onError: onMutationError,
    });
}

export function usePermanentlyDelete(): UseMutationResult<DrivePath[], unknown, readonly DrivePath[]> {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const viewerId = user?.id ?? '';
    return useMutation({
        mutationKey: driveKeys.owner(viewerId),
        mutationFn: (paths) =>
            sendByDrive(
                'permanently deleted',
                paths,
                async (ids, { ownerId, mountId }) => {
                    const response = await driveApi({ ownerId })({ mountId }).trash.delete.post({ ids });
                    if (response.error) throw new AppError(response);
                    return response.data;
                },
                (deleted) => {
                    for (const path of deleted) forgetPath(queryClient, path.ownerId, path.mountId, path.id);
                },
            ),
        onMutate: (paths) => patchDrivePaths(queryClient, ownerKeys(paths, driveKeys.trash), paths, 'remove'),
        onSettled: (_data, _error, paths) =>
            invalidateDriveChanged(
                queryClient,
                viewerId,
                paths.map((path) => ({
                    type:
                        path.mimeType === DRIVE_MIME_FOLDER
                            ? SSEventType.DRIVE_FOLDER_DELETED
                            : SSEventType.DRIVE_FILE_DELETED,
                    path,
                })),
            ),
        onError: onMutationError,
    });
}

// Empties the owner's own mounts. A team's trash also holds what teammates deleted, so no hook empties it.
export function useEmptyTrash(ownerId: string): UseMutationResult<void, unknown, void> {
    const queryClient = useQueryClient();
    const { data: mounts = [] } = useMounts(ownerId);
    return useMutation({
        mutationFn: async () => {
            await Promise.all(
                mounts.map(async (mount) => {
                    const response = await driveApi({ ownerId })({ mountId: mount.id }).trash.empty.post();
                    if (response.error) throw new AppError(response);
                }),
            );
        },
        onSettled: () =>
            invalidateTrash(
                queryClient,
                mounts.map((mount) => ({ ownerId, mountId: mount.id })),
            ),
        onError: onMutationError,
    });
}
