// Handles the mail events from the stream, which always concern the signed-in user's own mail. A sync or a bulk
// change sends one event per message, so a move, delete or arrival refetches what it touched once per burst: the
// message lists, the unread counts, the home size and the search results. A flag change carries the flags, so it sets
// them on the cached rows and refetches only the unread counts.

import type { QueryClient } from '@tanstack/react-query';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { debouncePerOwner } from '../debounce-per-owner';
import { invalidateHomeSize } from '../home';
import { invalidateSearchOwner } from '../search';
import {
    emailKeys,
    invalidateDraftUpdated,
    invalidateEmailDetails,
    invalidateMailboxesSoon,
    invalidateMailChanged,
    invalidateMailReceived,
    patchEmails,
} from './hooks/keys';

// So do the message lists, the home size and the search a sync touches.
const invalidateReceivedSoon = debouncePerOwner(invalidateMailReceived, 250, 1500);
const invalidateHomeSizeSoon = debouncePerOwner(invalidateHomeSize, 250, 1500);

export function handleMailSSEvent(event: SSEvent, queryClient: QueryClient, userId: string): void {
    if (!('mail' in event)) return;
    const { messageId } = event.mail;

    switch (event.type) {
        case SSEventType.MAIL_RECEIVED:
            invalidateReceivedSoon(queryClient, userId);
            invalidateMailboxesSoon(queryClient, userId);
            break;

        // The message's previews go with it, or an id seen again would show the parts it had.
        case SSEventType.MAIL_DELETED:
            queryClient.removeQueries({ queryKey: emailKeys.detail(userId, messageId) });
            invalidateMailChanged(queryClient, userId);
            invalidateHomeSizeSoon(queryClient, userId);
            break;

        case SSEventType.MAIL_MOVED:
            invalidateEmailDetails(queryClient, userId, [messageId]);
            invalidateMailChanged(queryClient, userId);
            break;

        // This tab's own change comes back too, and sets what its patch already set.
        case SSEventType.MAIL_FLAGS_CHANGED:
            patchEmails(queryClient, userId, [messageId], event.mail.flags);
            invalidateMailboxesSoon(queryClient, userId);
            break;

        case SSEventType.MAIL_DRAFT_UPDATED:
            invalidateDraftUpdated(queryClient, userId, messageId);
            invalidateMailboxesSoon(queryClient, userId);
            invalidateHomeSize(queryClient, userId);
            invalidateSearchOwner(queryClient, userId);
            break;

        case SSEventType.MAIL_SENT:
            invalidateMailboxesSoon(queryClient, userId);
            invalidateHomeSize(queryClient, userId);
            invalidateSearchOwner(queryClient, userId);
            break;
    }
}
