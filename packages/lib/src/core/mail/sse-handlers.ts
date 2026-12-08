// Handles the mail events from the stream, which always concern the signed-in user's own mail. An event carries the
// changed message's row, which the tab writes into its cached lists and search hits, so a sync that sends one event
// per message fetches no list page unless it empties a list's last page. Every kind then feeds the refetch this tab's
// own changes feed. Of the open messages, an event refetches only one whose body or mailbox changed, and one that
// changes the stored bytes refetches the home size too.

import type { QueryClient } from '@tanstack/react-query';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { invalidateHomeSize } from '../home';
import {
    invalidateEmailDetails,
    invalidateMailChanged,
    patchEmails,
    removeEmailDetails,
    upsertEmail,
} from './hooks/keys';

export function handleMailSSEvent(event: SSEvent, queryClient: QueryClient, userId: string): void {
    if (!('mail' in event)) return;
    const { messageId } = event.mail;
    const emptied =
        event.type === SSEventType.MAIL_DELETED
            ? patchEmails(queryClient, userId, [messageId], 'remove')
            : upsertEmail(queryClient, userId, event.mail.email);

    switch (event.type) {
        case SSEventType.MAIL_DELETED:
            removeEmailDetails(queryClient, userId, [messageId]);
            invalidateHomeSize(queryClient, userId);
            break;

        case SSEventType.MAIL_MOVED:
            invalidateEmailDetails(queryClient, userId, [messageId]);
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
    invalidateMailChanged(queryClient, userId, emptied);
}
