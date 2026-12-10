// Handles the drive events from the stream: each names one path. The handler refreshes that path's own
// detail at once, and once per burst of events every listing of the owners they name, such as their folders,
// their lists of a type and their search results, and the viewer's lists of several owners' items, such as
// Recent. handleSSEvent calls it for every event, and it ignores the events of the other domains.

import type { QueryClient } from '@tanstack/react-query';
import { DRIVE_MIME_CHAT } from '@workspace/lib/types/drive';
import type { SSEvent, SSEventTypeName } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { invalidateChatMatches } from '../chat/hooks/keys';
import { invalidateCollabDocument } from '../collab/hooks/keys';
import { oncePerBurst } from '../debounce-per-owner';
import { invalidateVersions } from '../versioning/hooks/keys';
import {
    forgetPath,
    invalidateAclUpdated,
    invalidateDriveChanged,
    invalidateEffectiveMembers,
    invalidateFileHistory,
    invalidatePath,
} from './hooks/keys';

// A chat found by its members depends on its ACL, its place and whether it is live, which these events change
// for the chats below a folder too, so on any path they refresh the cached lookups.
const CHAT_MATCH_EVENTS = new Set<SSEventTypeName>([
    SSEventType.DRIVE_ACL_SHARED,
    SSEventType.DRIVE_ACL_UNSHARED,
    SSEventType.DRIVE_ACL_UPDATED,
    SSEventType.DRIVE_PATH_MOVED,
    SSEventType.DRIVE_PATH_TRASHED,
    SSEventType.DRIVE_PATH_RESTORED,
    SSEventType.DRIVE_FOLDER_DELETED,
]);

// Keyed by the path's owner, but the chat lookups by the viewer, whose lookups they are.
const invalidateFileHistorySoon = oncePerBurst(invalidateFileHistory);
const invalidateEffectiveMembersSoon = oncePerBurst(invalidateEffectiveMembers);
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
            invalidateDriveChanged(queryClient, userId, []);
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
            break;
    }
    invalidateDriveChanged(queryClient, userId, [event]);
}
