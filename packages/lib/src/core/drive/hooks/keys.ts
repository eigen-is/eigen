// The Drive query keys, each scoped to an owner but for a few that mean everything the user sees, and what the write
// hooks and the drive SSE handler do to the cache. A write such as a rename patches every cached copy before it is
// sent. Once answered, it and the stream's events share one burst per viewer (invalidateDriveChanged), which refetches
// every listing of their owners once. An upload or a copy, for example, refreshes its folder at once
// (invalidateItemCreated).

import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import type { SSEventDrive, SSEventTypeName } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { uniqBy } from 'es-toolkit';
import { cancelAndPatch } from '../../bulk';
import { invalidateCollabMount } from '../../collab/hooks/keys';
import { oncePerBurst } from '../../debounce-per-owner';
import { invalidateHomeSize } from '../../home';
import { invalidateSearchOwner } from '../../search';

export const driveKeys = {
    all: ['drive'] as const,
    owner: (ownerId: string) => [...driveKeys.all, ownerId] as const,
    mounts: (ownerId: string) => [...driveKeys.owner(ownerId), 'mounts'] as const,
    root: (ownerId: string, mountId: string) => [...driveKeys.owner(ownerId), 'root', mountId] as const,
    folders: (ownerId: string) => [...driveKeys.owner(ownerId), 'folder'] as const,
    folder: (ownerId: string, mountId: string, pathId: string) =>
        [...driveKeys.folders(ownerId), mountId, pathId] as const,
    mimeTypes: (ownerId: string) => [...driveKeys.owner(ownerId), 'mime'] as const,
    // The user's own and their teams' files of one type, so the key has no owner.
    mimeAllTypes: () => [...driveKeys.all, 'mimeAll'] as const,
    mimeAll: (mimeType: string) => [...driveKeys.mimeAllTypes(), mimeType] as const,
    mountMime: (ownerId: string, mountId: string, mimeType: string) =>
        [...driveKeys.mimeTypes(ownerId), mountId, mimeType] as const,
    path: (ownerId: string, mountId: string, pathId: string) =>
        [...driveKeys.owner(ownerId), 'path', mountId, pathId] as const,
    breadcrumbs: (ownerId: string) => [...driveKeys.owner(ownerId), 'breadcrumb'] as const,
    breadcrumb: (ownerId: string, mountId: string, pathId: string) =>
        [...driveKeys.breadcrumbs(ownerId), mountId, pathId] as const,
    permissionsForOwner: (ownerId: string) => [...driveKeys.owner(ownerId), 'permissions'] as const,
    permissions: (ownerId: string, mountId: string, pathId: string) =>
        [...driveKeys.permissionsForOwner(ownerId), mountId, pathId] as const,
    shared: (ownerId: string, to: 'by-me' | 'with-me') => [...driveKeys.owner(ownerId), 'shared', to] as const,
    textPreview: (ownerId: string, mountId: string, pathId: string, updatedAt?: Date) =>
        [...driveKeys.owner(ownerId), 'text-preview', mountId, pathId, updatedAt?.getTime()] as const,
    vcardPreview: (ownerId: string, mountId: string, pathId: string, updatedAt: Date) =>
        [...driveKeys.owner(ownerId), 'vcard-preview', mountId, pathId, updatedAt.getTime()] as const,
    emlPreview: (ownerId: string, mountId: string, pathId: string, updatedAt: Date) =>
        [...driveKeys.owner(ownerId), 'eml-preview', mountId, pathId, updatedAt.getTime()] as const,
    icsPreview: (ownerId: string, mountId: string, pathId: string, updatedAt: Date) =>
        [...driveKeys.owner(ownerId), 'ics-preview', mountId, pathId, updatedAt.getTime()] as const,
    effectiveMembersForOwner: (ownerId: string) => [...driveKeys.owner(ownerId), 'effective-members'] as const,
    effectiveMembers: (ownerId: string, mountId: string, pathId: string) =>
        [...driveKeys.effectiveMembersForOwner(ownerId), mountId, pathId] as const,
    trash: (ownerId: string) => [...driveKeys.owner(ownerId), 'trash'] as const,
    trashList: (ownerId: string, mountId: string) => [...driveKeys.trash(ownerId), mountId] as const,
    history: (ownerId: string) => [...driveKeys.owner(ownerId), 'history'] as const,
    fileHistory: (ownerId: string, mountId: string, pathId: string, limit: number) =>
        [...driveKeys.history(ownerId), mountId, pathId, limit] as const,
    watches: (ownerId: string) => [...driveKeys.owner(ownerId), 'watches'] as const,
    // Everything the user watches, in their own home, their teams' and their sharers', so the key has no owner.
    watchesAll: () => [...driveKeys.all, 'watchesAll'] as const,
    pathWatched: (ownerId: string, mountId: string, pathId: string) =>
        [...driveKeys.watches(ownerId), mountId, pathId] as const,
    recent: (ownerId: string) => [...driveKeys.owner(ownerId), 'recent'] as const,
};

// Where an item is listed: its folder, and the lists of its type when it has one.
type Listed = { ownerId: string; mountId: string; parentId?: string | null; mimeType?: string | null };

// What one stream event or one write of this tab changed, named as the server's event names it.
type DriveChange = Pick<SSEventDrive, 'type' | 'path'>;

// The events that change a trash, so only these refetch an open Trash page.
const TRASH_EVENTS = new Set<SSEventTypeName>([
    SSEventType.DRIVE_PATH_TRASHED,
    SSEventType.DRIVE_PATH_RESTORED,
    SSEventType.DRIVE_FILE_DELETED,
    SSEventType.DRIVE_FOLDER_DELETED,
]);

// The stream and the write hooks share one burst per viewer, so a write and its own echo refetch each listing of their
// owners once, which also puts back what a failed write had patched. No changes refetch only the viewer's lists.
export function invalidateDriveChanged(
    queryClient: QueryClient,
    viewerId: string,
    changes: readonly DriveChange[],
): void {
    if (changes.length === 0) driveChangedSoon(queryClient, viewerId);
    for (const change of changes) driveChangedSoon(queryClient, viewerId, change);
}

const driveChangedSoon = oncePerBurst<DriveChange>(
    (queryClient, viewerId, changes) => {
        for (const [ownerId, owned] of Map.groupBy(changes, (change) => change.path.ownerId)) {
            invalidateListings(queryClient, ownerId, owned);
            invalidateSearchOwner(queryClient, ownerId);
            invalidateFileHistory(queryClient, ownerId);
        }
        if (changes.length > 0) queryClient.invalidateQueries({ queryKey: driveKeys.mimeAllTypes() });
        invalidateTrash(
            queryClient,
            changes.filter((change) => TRASH_EVENTS.has(change.type)).map(({ path }) => path),
        );
        invalidateViewerLists(queryClient, viewerId);
    },
    { heldBy: driveKeys.owner },
);

// The lists that show a path by its row outside the trash: its folder, the lists of its type, and the viewer's lists
// of several owners' items.
export function listsShowing(viewerId: string, paths: readonly DrivePath[]): QueryKey[] {
    return [
        ...ownerKeys(paths, driveKeys.folders),
        ...ownerKeys(paths, driveKeys.mimeTypes),
        driveKeys.mimeAllTypes(),
        driveKeys.shared(viewerId, 'by-me'),
        driveKeys.shared(viewerId, 'with-me'),
        driveKeys.recent(viewerId),
        driveKeys.watchesAll(),
    ];
}

// One key per owner of the paths, such as driveKeys.trash.
export function ownerKeys(paths: readonly DrivePath[], key: (ownerId: string) => QueryKey): QueryKey[] {
    return [...new Set(paths.map((path) => path.ownerId))].map((ownerId) => key(ownerId));
}

// 'remove' takes the paths out of the lists, and fields set them on each row. The paths' own detail gets the fields
// too, or for a remove those of `detail`, such as a move's new parent.
export async function patchDrivePaths(
    queryClient: QueryClient,
    lists: readonly QueryKey[],
    paths: readonly DrivePath[],
    patch: 'remove' | Partial<DrivePath>,
    detail: Partial<DrivePath> | undefined = patch === 'remove' ? undefined : patch,
): Promise<void> {
    const named = new Set(paths.map((path) => path.id));
    const patchRows = (rows: DrivePath[]) => {
        if (!rows.some((row) => named.has(row.id))) return undefined;
        if (patch === 'remove') return rows.filter((row) => !named.has(row.id));
        return rows.map((row) => (named.has(row.id) ? { ...row, ...patch } : row));
    };
    const details = detail ? paths.map((path) => driveKeys.path(path.ownerId, path.mountId, path.id)) : [];
    await Promise.all([
        ...lists.map((queryKey) => cancelAndPatch(queryClient, { queryKey }, patchRows)),
        ...details.map((queryKey) =>
            cancelAndPatch<DrivePath | null>(queryClient, { queryKey, exact: true }, (path) =>
                path ? { ...path, ...detail } : undefined,
            ),
        ),
    ]);
}

// The viewer's own lists of items from several owners, which show each item by name wherever it lives and only
// while the viewer may read it.
export function invalidateViewerLists(queryClient: QueryClient, viewerId: string): void {
    queryClient.invalidateQueries({ queryKey: driveKeys.shared(viewerId, 'by-me') });
    queryClient.invalidateQueries({ queryKey: driveKeys.shared(viewerId, 'with-me') });
    queryClient.invalidateQueries({ queryKey: driveKeys.recent(viewerId) });
    queryClient.invalidateQueries({ queryKey: driveKeys.watchesAll() });
}

// A path's own detail, such as its size, its etag or its members, after a change that keeps the path where it is.
export function invalidatePath(queryClient: QueryClient, ownerId: string, mountId: string, pathId: string): void {
    queryClient.invalidateQueries({ queryKey: driveKeys.path(ownerId, mountId, pathId) });
}

// A path that is gone is dropped, because a refetch of its detail or its breadcrumb would only fail.
export function forgetPath(queryClient: QueryClient, ownerId: string, mountId: string, pathId: string): void {
    queryClient.removeQueries({ queryKey: driveKeys.path(ownerId, mountId, pathId) });
    queryClient.removeQueries({ queryKey: driveKeys.breadcrumb(ownerId, mountId, pathId) });
}

export function invalidateItemCreated(
    queryClient: QueryClient,
    ownerId: string,
    mountId: string,
    parentId: string | null | undefined,
    mimeType?: string | null,
): void {
    invalidateListingsOf(queryClient, { ownerId, mountId, parentId, mimeType });
    invalidateHomeSize(queryClient, ownerId);
}

export function invalidateAclUpdated(queryClient: QueryClient, path: SSEventDrive['path']): void {
    queryClient.invalidateQueries({ queryKey: driveKeys.shared(path.ownerId, 'by-me') });
    queryClient.invalidateQueries({ queryKey: driveKeys.shared(path.ownerId, 'with-me') });
    // A folder's ACL decides what may be done with everything below it.
    queryClient.invalidateQueries({ queryKey: driveKeys.permissionsForOwner(path.ownerId) });
    invalidatePath(queryClient, path.ownerId, path.mountId, path.id);
    invalidateBreadcrumbs(queryClient, path.ownerId);
    invalidateCollabMount(queryClient, path.ownerId, path.mountId);
    // The document apps' lists read the mime queries and hand their rows to the share dialog, which would
    // otherwise reopen on the old ACL.
    invalidateListingsOf(queryClient, path);
}

export function invalidateTrash(queryClient: QueryClient, drives: readonly Listed[]): void {
    for (const { ownerId, mountId } of uniqBy(drives, (drive) => `${drive.ownerId}/${drive.mountId}`)) {
        queryClient.invalidateQueries({ queryKey: driveKeys.trashList(ownerId, mountId) });
    }
}

export function invalidateFileHistory(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: driveKeys.history(ownerId) });
}

// An ancestor's ACL change alters the members of every path below it, so the owner's whole family goes.
export function invalidateEffectiveMembers(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: driveKeys.effectiveMembersForOwner(ownerId) });
}

// Every listing of the owner, whatever the changes named: a folder row shows the size of all below it, and neither
// the items below a folder nor a renamed file's old type send events of their own.
function invalidateListings(queryClient: QueryClient, ownerId: string, changes: readonly DriveChange[]): void {
    queryClient.invalidateQueries({ queryKey: driveKeys.folders(ownerId) });
    queryClient.invalidateQueries({ queryKey: driveKeys.mimeTypes(ownerId) });
    invalidateHomeSize(queryClient, ownerId);

    // A breadcrumb holds every folder above its path and the path itself.
    const placed = changes.filter(
        (change) => change.type === SSEventType.DRIVE_PATH_RENAMED || change.type === SSEventType.DRIVE_PATH_MOVED,
    );
    if (placed.some((change) => change.path.mimeType === DRIVE_MIME_FOLDER)) {
        invalidateBreadcrumbs(queryClient, ownerId);
    } else {
        for (const { path } of placed) {
            queryClient.invalidateQueries({ queryKey: driveKeys.breadcrumb(ownerId, path.mountId, path.id) });
        }
    }
}

// A breadcrumb holds the name and the ACL of every folder above its path, so a rename, a move or a new ACL of
// one folder stales the breadcrumbs of everything below it.
function invalidateBreadcrumbs(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: driveKeys.breadcrumbs(ownerId) });
}

// The listings that show an item: its folder, and the lists of its type when it has one.
function invalidateListingsOf(queryClient: QueryClient, { ownerId, mountId, parentId, mimeType }: Listed): void {
    // A root has no folder.
    if (parentId) queryClient.invalidateQueries({ queryKey: driveKeys.folder(ownerId, mountId, parentId) });
    if (!mimeType) return;
    queryClient.invalidateQueries({ queryKey: driveKeys.mimeTypes(ownerId) });
    queryClient.invalidateQueries({ queryKey: driveKeys.mimeAllTypes() });
}
