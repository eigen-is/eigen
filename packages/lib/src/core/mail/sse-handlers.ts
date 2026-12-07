// Handles the mail events from the stream, which always concern the signed-in user's own mail. A sync or a bulk
// change sends one event per message, so every kind refetches the lists, the unread counts and the search once per
// burst, through the same debounce as this tab's own changes. Of the open messages, an event touches only the one it
// names, such as a moved or deleted one, and an event that changes the stored bytes refetches the home size too.

import type { QueryClient } from '@tanstack/react-query';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { invalidateHomeSize } from '../home';
import { emailKeys, invalidateEmailDetails, invalidateMailChanged, removeEmailDetails } from './hooks/keys';

export function handleMailSSEvent(event: SSEvent, queryClient: QueryClient, userId: string): void {
    if (!('mail' in event)) return;
    const { messageId } = event.mail;

    switch (event.type) {
        case SSEventType.MAIL_DELETED:
            removeEmailDetails(queryClient, userId, [messageId]);
            invalidateHomeSize(queryClient, userId);
            break;

        case SSEventType.MAIL_MOVED:
            invalidateEmailDetails(queryClient, userId, [messageId]);
            break;

        // Opening a message marks it read only when its copy says unread, so a closed copy must not keep a read that
        // was undone elsewhere. The open copy isn't fetched again for a flag, and neither are the previews.
        case SSEventType.MAIL_FLAGS_CHANGED:
            queryClient.invalidateQueries({
                queryKey: emailKeys.detail(userId, messageId),
                exact: true,
                refetchType: 'none',
            });
            break;

        case SSEventType.MAIL_DRAFT_UPDATED:
            invalidateEmailDetails(queryClient, userId, [messageId]);
            invalidateHomeSize(queryClient, userId);
            break;

        case SSEventType.MAIL_RECEIVED:
        case SSEventType.MAIL_SENT:
            invalidateHomeSize(queryClient, userId);
            break;
    }
    invalidateMailChanged(queryClient, userId);
}
