// Handles the drive events from the stream: each names one path. The handler refreshes that path's own
// detail at once, and once per burst of events every listing of the owners they name, such as their folders,
// their lists of a type and their search results, and the viewer's lists of several owners' items, such as
// Recent. handleSSEvent calls it for every event, and it ignores the events of the other domains.

import type { QueryClient } from '@tanstack/react-query';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { invalidateCollabDocument } from '../collab/hooks/keys';
import { oncePerBurst } from '../debounce-per-owner';
import { invalidateVersions } from '../versioning/hooks/keys';
import { forgetPath, invalidateDriveChanged, invalidateFileHistory, invalidatePath } from './hooks/keys';

const invalidateFileHistorySoon = oncePerBurst(invalidateFileHistory);

export function handleDriveSSEvent(event: SSEvent, queryClient: QueryClient, userId: string): void {
    if (!('path' in event)) return;
    const { path } = event;

    switch (event.type) {
        // A restore and Delete history record a file event too, so the document's version list refetches with it.
        case SSEventType.DRIVE_FILE_HISTORY_UPDATED:
            invalidateFileHistorySoon(queryClient, path.ownerId);
            invalidateVersions(queryClient, path.ownerId, path.mountId, path.id);
            return;

        case SSEventType.DRIVE_PATH_RENAMED:
            invalidatePath(queryClient, path.ownerId, path.mountId, path.id);
            invalidateCollabDocument(queryClient, path.ownerId, path.mountId, path.id);
            break;

        case SSEventType.DRIVE_PATH_TRASHED:
        case SSEventType.DRIVE_FOLDER_DELETED:
        case SSEventType.DRIVE_FILE_DELETED:
            forgetPath(queryClient, path.ownerId, path.mountId, path.id);
            break;

        // An open preview reads the path's detail: an overwrite changes its size, its thumbnail's cache-bust
        // and its text preview's key. The Share dialog reads its ACL.
        default:
            invalidatePath(queryClient, path.ownerId, path.mountId, path.id);
    }
    invalidateDriveChanged(queryClient, userId, [event]);
}
