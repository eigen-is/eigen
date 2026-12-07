// Handles the mail events from the stream, which always concern the signed-in user's own mail. A sync or a bulk
// change sends one event per message, so each kind refetches what it touched once per burst: the message lists, the
// unread counts, the home size and the search results. Of the open messages, an event touches only the one it names.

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
    invalidateMailboxes,
    invalidateMailChanged,
    invalidateMailReceived,
} from './hooks/keys';

// The unread counts refetch once per burst, and every 1.5 s while a long sync goes on.
const invalidateMailboxesSoon = debouncePerOwner(invalidateMailboxes, 250, 1500);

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

        // Opening a message marks it read only when its copy says unread, so a closed copy must not keep a read that
        // was undone elsewhere. The open copy isn't fetched again for a flag, and neither are the previews.
        case SSEventType.MAIL_FLAGS_CHANGED:
            queryClient.invalidateQueries({
                queryKey: emailKeys.detail(userId, messageId),
                exact: true,
                refetchType: 'none',
            });
            invalidateMailChanged(queryClient, userId);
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
