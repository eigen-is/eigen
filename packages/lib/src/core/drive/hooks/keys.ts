// The Drive query keys, each scoped to an owner but for a few that mean everything the user sees, and what the write
// hooks and the drive SSE handler do to the cache. A write such as a rename patches every cached copy before it is
// sent. Once answered, it and the stream's events share one burst per viewer (invalidateDriveChanged), which refetches
// the listings they name once. An upload or a copy, for example, refreshes its folder at once (invalidateItemCreated).

import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_FOLDER, mimeTypeOfSlug } from '@workspace/lib/types/drive';
import type { SSEventDrive, SSEventTypeName } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { uniqBy } from 'es-toolkit';
import { cancelLoaded, isBulkChanging, patchCached } from '../../bulk';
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
    mountFolders: (ownerId: string, mountId: string) => [...driveKeys.folders(ownerId), mountId] as const,
    folder: (ownerId: string, mountId: string, pathId: string) =>
        [...driveKeys.mountFolders(ownerId, mountId), pathId] as const,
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
    permissions: (ownerId: string, mountId: string, pathId: string) =>
        [...driveKeys.owner(ownerId), 'permissions', mountId, pathId] as const,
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

// The events that change a trash. The sidebar keeps every drive's trash list open, so only these refetch it.
const TRASH_EVENTS = new Set<SSEventTypeName>([
    SSEventType.DRIVE_PATH_TRASHED,
    SSEventType.DRIVE_PATH_RESTORED,
    SSEventType.DRIVE_FILE_DELETED,
    SSEventType.DRIVE_FOLDER_DELETED,
]);

// The stream and the write hooks share one burst per viewer, so a burst of events, or a write and its own echo,
// refetch each listing they name once. With no changes it refetches only the viewer's lists, as an ACL change does.
// A write hook calls it once answered, right or wrong, and the refetch puts back what a failed write had patched.
export function invalidateDriveChanged(
    queryClient: QueryClient,
    viewerId: string,
    changes: readonly DriveChange[],
): void {
    if (changes.length === 0) driveChangedSoon(queryClient, viewerId);
    for (const change of changes) driveChangedSoon(queryClient, viewerId, change);
}

// A write of this tab still out holds the burst, which goes again with all it named, since a listing read before
// the write lands would bring back the rows it patched.
const driveChangedSoon = oncePerBurst<DriveChange>((queryClient, viewerId, changes) => {
    if (isBulkChanging(queryClient, driveKeys.owner(viewerId))) {
        invalidateDriveChanged(queryClient, viewerId, changes);
        return;
    }
    for (const [ownerId, owned] of Map.groupBy(changes, (change) => change.path.ownerId)) {
        invalidateListingsNamed(queryClient, ownerId, owned);
        invalidateSearchOwner(queryClient, ownerId);
        invalidateFileHistory(queryClient, ownerId);
    }
    invalidateTrash(
        queryClient,
        changes.filter((change) => TRASH_EVENTS.has(change.type)).map(({ path }) => path),
    );
    invalidateViewerLists(queryClient, viewerId);
});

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
// too, or for a remove those of `detail`, such as a move's new parent. A fetch on its way would undo the patch, so it
// is cancelled first.
export async function patchDrivePaths(
    queryClient: QueryClient,
    lists: readonly QueryKey[],
    paths: readonly DrivePath[],
    patch: 'remove' | Partial<DrivePath>,
    detail: Partial<DrivePath> | undefined = patch === 'remove' ? undefined : patch,
): Promise<void> {
    const details = detail ? paths.map((path) => driveKeys.path(path.ownerId, path.mountId, path.id)) : [];
    await cancelLoaded(queryClient, [...lists, ...details]);
    const named = new Set(paths.map((path) => path.id));
    for (const queryKey of lists) {
        patchCached<DrivePath[]>(queryClient, { queryKey }, (rows) => {
            if (!rows.some((row) => named.has(row.id))) return undefined;
            if (patch === 'remove') return rows.filter((row) => !named.has(row.id));
            return rows.map((row) => (named.has(row.id) ? { ...row, ...patch } : row));
        });
    }
    for (const queryKey of details) {
        patchCached<DrivePath | null>(queryClient, { queryKey, exact: true }, (path) =>
            path ? { ...path, ...detail } : undefined,
        );
    }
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
    invalidateListingsOf(queryClient, [{ ownerId, mountId, parentId, mimeType }]);
    invalidateHomeSize(queryClient, ownerId);
}

export function invalidateAclUpdated(queryClient: QueryClient, path: SSEventDrive['path']): void {
    queryClient.invalidateQueries({ queryKey: driveKeys.shared(path.ownerId, 'by-me') });
    queryClient.invalidateQueries({ queryKey: driveKeys.shared(path.ownerId, 'with-me') });
    queryClient.invalidateQueries({ queryKey: driveKeys.permissions(path.ownerId, path.mountId, path.id) });
    invalidatePath(queryClient, path.ownerId, path.mountId, path.id);
    invalidateBreadcrumbs(queryClient, path.ownerId);
    invalidateCollabMount(queryClient, path.ownerId, path.mountId);
    // The document apps' lists read the mime queries and hand their rows to the share dialog, which would
    // otherwise reopen on the old ACL.
    invalidateListingsOf(queryClient, [path]);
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

// A rename and a new folder change no size, so only their own folder lists them anew.
const SIZE_KEEPING_EVENTS = new Set<SSEventTypeName>([
    SSEventType.DRIVE_PATH_RENAMED,
    SSEventType.DRIVE_FOLDER_CREATED,
]);

// The items below a folder send no events of their own, so these change the lists of every type.
const FOLDER_CONTENT_EVENTS = new Set<SSEventTypeName>([
    SSEventType.DRIVE_PATH_MOVED,
    SSEventType.DRIVE_PATH_TRASHED,
    SSEventType.DRIVE_PATH_RESTORED,
    SSEventType.DRIVE_FOLDER_DELETED,
]);

// The listings one owner's changes name, each once. A folder row shows the size of all below it,
// and a change names only its own folder, so a change of size refetches every folder listing of its drive.
function invalidateListingsNamed(queryClient: QueryClient, ownerId: string, changes: readonly DriveChange[]): void {
    const resized = new Set(
        changes.filter((change) => !SIZE_KEEPING_EVENTS.has(change.type)).map((change) => change.path.mountId),
    );
    for (const mountId of resized) {
        queryClient.invalidateQueries({ queryKey: driveKeys.mountFolders(ownerId, mountId) });
    }
    invalidateFolders(
        queryClient,
        changes.map(({ path }) => path).filter((path) => !resized.has(path.mountId)),
    );
    if (resized.size > 0) invalidateHomeSize(queryClient, ownerId);

    const isFolder = (change: DriveChange) => change.path.mimeType === DRIVE_MIME_FOLDER;
    const folderContent = changes.some((change) => isFolder(change) && FOLDER_CONTENT_EVENTS.has(change.type));
    invalidateMimeLists(
        queryClient,
        ownerId,
        folderContent ? undefined : new Set(changes.flatMap((change) => change.path.mimeType ?? [])),
    );

    // A breadcrumb holds every folder above its path and the path itself.
    const placed = changes.filter(
        (change) => change.type === SSEventType.DRIVE_PATH_RENAMED || change.type === SSEventType.DRIVE_PATH_MOVED,
    );
    if (placed.some(isFolder)) {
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

// The lists of a type, in the owner's drives and across owners, that show any of mimeTypes, or all of them without
// it. A list's key ends in a MIME type prefix in its URL form, such as `image` or `application-eigendoc`.
function invalidateMimeLists(queryClient: QueryClient, ownerId: string, mimeTypes?: ReadonlySet<string>): void {
    const predicate =
        mimeTypes &&
        (({ queryKey }: Query): boolean => {
            const slug = queryKey.at(-1);
            return typeof slug === 'string' && [...mimeTypes].some((type) => type.startsWith(mimeTypeOfSlug(slug)));
        });
    queryClient.invalidateQueries({ queryKey: driveKeys.mimeTypes(ownerId), predicate });
    queryClient.invalidateQueries({ queryKey: driveKeys.mimeAllTypes(), predicate });
}

// The listings that show the items: each one's folder, and the lists of a type when one has a type. Each goes
// once however many of the items it shows, because every invalidation of an open listing starts its fetch.
function invalidateListingsOf(queryClient: QueryClient, items: readonly Listed[]): void {
    invalidateFolders(queryClient, items);
    const typed = items.filter((item) => item.mimeType);
    for (const ownerId of new Set(typed.map((item) => item.ownerId))) {
        queryClient.invalidateQueries({ queryKey: driveKeys.mimeTypes(ownerId) });
    }
    if (typed.length > 0) queryClient.invalidateQueries({ queryKey: driveKeys.mimeAllTypes() });
}

function invalidateFolders(queryClient: QueryClient, items: readonly Listed[]): void {
    for (const { ownerId, mountId, parentId } of uniqBy(
        items,
        (item) => `${item.ownerId}/${item.mountId}/${item.parentId}`,
    )) {
        // A root has no folder.
        if (parentId) queryClient.invalidateQueries({ queryKey: driveKeys.folder(ownerId, mountId, parentId) });
    }
}
