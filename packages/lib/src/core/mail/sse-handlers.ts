// Handles the mail events from the stream, which always concern the signed-in user's own mail. An event carries the
// changed message's row, which the tab writes into its cached lists and search hits, so a sync that sends one event
// per message fetches no list page. Every kind then feeds the refetch this tab's own changes feed. Of the open messages, an event refetches only one whose body or mailbox changed, and one that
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
    if (event.type === SSEventType.MAIL_DELETED) {
        patchEmails(queryClient, userId, [event.messageId], 'remove');
        removeEmailDetails(queryClient, userId, [event.messageId]);
        invalidateHomeSize(queryClient, userId);
    } else if ('email' in event) {
        const { email } = event;
        upsertEmail(queryClient, userId, email);
        switch (event.type) {
            case SSEventType.MAIL_MOVED:
                invalidateEmailDetails(queryClient, userId, [email.id]);
                break;

            case SSEventType.MAIL_DRAFT_UPDATED:
                invalidateEmailDetails(queryClient, userId, [email.id]);
                invalidateHomeSize(queryClient, userId);
                break;

            case SSEventType.MAIL_RECEIVED:
            case SSEventType.MAIL_SENT:
                invalidateHomeSize(queryClient, userId);
                break;
        }
    } else {
        return;
    }
    invalidateMailChanged(queryClient, userId);
}
