// Handles the drive events from the stream: each names one path. The handler refreshes that path's own
// detail at once, and once per burst of events the listings they name, such as their folders and the lists
// of their types, the owner's search results, and the viewer's lists of several owners' items, such as
// Recent. handleSSEvent calls it for every event, and it ignores the events of the other domains.

import type { QueryClient } from '@tanstack/react-query';
import { DRIVE_MIME_CHAT, DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import type { SSEvent, SSEventDrive, SSEventTypeName } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { uniqBy } from 'es-toolkit';
import { invalidateChatMatches } from '../chat/hooks/keys';
import { invalidateCollabDocument } from '../collab/hooks/keys';
import { oncePerBurst } from '../debounce-per-owner';
import { invalidateHomeSize } from '../home';
import { invalidateSearchOwner } from '../search';
import { invalidateVersions } from '../versioning/hooks/keys';
import {
    driveKeys,
    forgetPath,
    invalidateAclUpdated,
    invalidateBreadcrumbs,
    invalidateEffectiveMembers,
    invalidateMimeLists,
    invalidatePath,
    invalidateViewerLists,
} from './hooks/keys';
import { invalidateFileHistory } from './hooks/use-file-history';

// A chat found by its members depends on its ACL, its place and whether it is live. A folder's ACL
// reaches the chats below it, and the items below a trashed, restored or deleted folder send no events
// of their own. So these events on any path refresh the cached lookups, not only a chat's.
const CHAT_MATCH_EVENTS = new Set<SSEventTypeName>([
    SSEventType.DRIVE_ACL_SHARED,
    SSEventType.DRIVE_ACL_UNSHARED,
    SSEventType.DRIVE_ACL_UPDATED,
    SSEventType.DRIVE_PATH_MOVED,
    SSEventType.DRIVE_PATH_TRASHED,
    SSEventType.DRIVE_PATH_RESTORED,
    SSEventType.DRIVE_FOLDER_DELETED,
]);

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

// A burst sends one event per item, so the listings its events name refetch once per burst per owner. A folder
// row shows the size of all below it, and an event names only its own folder, so a change of size refetches
// every folder listing of its drive.
const invalidateListingsSoon = oncePerBurst<SSEventDrive>((queryClient, ownerId, events) => {
    const resized = new Set(
        events.filter((event) => !SIZE_KEEPING_EVENTS.has(event.type)).map((event) => event.path.mountId),
    );
    for (const mountId of resized) {
        queryClient.invalidateQueries({ queryKey: driveKeys.mountFolders(ownerId, mountId) });
    }
    const named = events.filter(({ path }) => !resized.has(path.mountId));
    for (const { path } of uniqBy(named, ({ path }) => `${path.mountId}/${path.parentId}`)) {
        // A root has no folder.
        if (path.parentId) {
            queryClient.invalidateQueries({ queryKey: driveKeys.folder(ownerId, path.mountId, path.parentId) });
        }
    }
    if (resized.size > 0) invalidateHomeSize(queryClient, ownerId);

    const isFolder = (event: SSEventDrive) => event.path.mimeType === DRIVE_MIME_FOLDER;
    const folderContent = events.some((event) => isFolder(event) && FOLDER_CONTENT_EVENTS.has(event.type));
    invalidateMimeLists(
        queryClient,
        ownerId,
        folderContent ? undefined : new Set(events.flatMap((event) => event.path.mimeType ?? [])),
    );

    // A breadcrumb holds every folder above its path and the path itself.
    const placed = events.filter(
        (event) => event.type === SSEventType.DRIVE_PATH_RENAMED || event.type === SSEventType.DRIVE_PATH_MOVED,
    );
    if (placed.some(isFolder)) {
        invalidateBreadcrumbs(queryClient, ownerId);
    } else {
        for (const { path } of placed) {
            queryClient.invalidateQueries({ queryKey: driveKeys.breadcrumb(ownerId, path.mountId, path.id) });
        }
    }

    invalidateSearchOwner(queryClient, ownerId);
    invalidateFileHistory(queryClient, ownerId);
});
const invalidateFileHistorySoon = oncePerBurst(invalidateFileHistory);
const invalidateEffectiveMembersSoon = oncePerBurst(invalidateEffectiveMembers);

// The sidebar keeps every drive's trash list open, so only the events that change a trash refetch it.
const invalidateTrashSoon = oncePerBurst((queryClient, ownerId) => {
    queryClient.invalidateQueries({ queryKey: driveKeys.trash(ownerId) });
});

// Keyed by the viewer, whose lists these are, where the ones above are keyed by the path's owner.
const invalidateViewerListsSoon = oncePerBurst(invalidateViewerLists);
const invalidateChatMatchesSoon = oncePerBurst(invalidateChatMatches);

export function handleDriveSSEvent(event: SSEvent, queryClient: QueryClient, userId: string): void {
    if (!('path' in event)) return;
    const { path } = event;

    if (path.mimeType === DRIVE_MIME_CHAT || CHAT_MATCH_EVENTS.has(event.type)) {
        invalidateChatMatchesSoon(queryClient, userId);
    }

    switch (event.type) {
        case SSEventType.DRIVE_ACL_SHARED:
        case SSEventType.DRIVE_ACL_UNSHARED:
        case SSEventType.DRIVE_ACL_UPDATED:
            invalidateViewerListsSoon(queryClient, userId);
            invalidateAclUpdated(queryClient, path);
            invalidateEffectiveMembersSoon(queryClient, path.ownerId);
            invalidateFileHistorySoon(queryClient, path.ownerId);
            return;

        // A restore and Delete history record a file event too, so the document's version list refetches with it.
        case SSEventType.DRIVE_FILE_HISTORY_UPDATED:
            invalidateFileHistorySoon(queryClient, path.ownerId);
            invalidateVersions(queryClient, path.ownerId, path.mountId, path.id);
            return;

        // An open preview reads the path's detail: an overwrite changes its size, its thumbnail's cache-bust
        // and its text preview's key.
        case SSEventType.DRIVE_FILE_UPLOADED:
        case SSEventType.DRIVE_PATH_MOVED:
            invalidatePath(queryClient, path.ownerId, path.mountId, path.id);
            break;

        case SSEventType.DRIVE_PATH_RENAMED:
            invalidatePath(queryClient, path.ownerId, path.mountId, path.id);
            invalidateCollabDocument(queryClient, path.ownerId, path.mountId, path.id);
            break;

        case SSEventType.DRIVE_PATH_TRASHED:
        case SSEventType.DRIVE_FOLDER_DELETED:
        case SSEventType.DRIVE_FILE_DELETED:
            forgetPath(queryClient, path.ownerId, path.mountId, path.id);
            invalidateTrashSoon(queryClient, path.ownerId);
            break;

        case SSEventType.DRIVE_PATH_RESTORED:
            invalidateTrashSoon(queryClient, path.ownerId);
            break;
    }
    invalidateListingsSoon(queryClient, path.ownerId, event);
    invalidateViewerListsSoon(queryClient, userId);
}
