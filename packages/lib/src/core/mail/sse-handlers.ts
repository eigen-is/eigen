// Handles the mail events from the stream, each for the account it names: the user's own or that of a team they are in.
// An event carries the changed message's row, which the tab writes into its cached lists and search hits, so a sync
// that sends one event per message fetches no list page. Every kind then feeds the refetch this tab's own changes
// feed. Of the open messages, an event refetches only one whose body or mailbox changed, and a change of stored bytes
// the home size. A large batch sends one event for the whole account, which refetches all of these.

import type { QueryClient } from '@tanstack/react-query';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { invalidateHomeSize } from '../home';
import {
    invalidateEmailDetails,
    invalidateMailAccount,
    invalidateMailChanged,
    patchEmails,
    removeEmailDetails,
    upsertEmail,
} from './hooks/keys';

export function handleMailSSEvent(event: SSEvent, queryClient: QueryClient): void {
    if (event.type === SSEventType.MAIL_ACCOUNT_CHANGED) {
        invalidateMailAccount(queryClient, event.ownerId);
        invalidateHomeSize(queryClient, event.ownerId);
    } else if (event.type === SSEventType.MAIL_DELETED) {
        const { ownerId, messageId } = event;
        patchEmails(queryClient, ownerId, [messageId], 'remove');
        removeEmailDetails(queryClient, ownerId, [messageId]);
        invalidateHomeSize(queryClient, ownerId);
        invalidateMailChanged(queryClient, ownerId);
    } else if ('email' in event) {
        const { ownerId, email } = event;
        upsertEmail(queryClient, ownerId, email);
        switch (event.type) {
            case SSEventType.MAIL_MOVED:
                invalidateEmailDetails(queryClient, ownerId, [email.id]);
                break;

            case SSEventType.MAIL_DRAFT_UPDATED:
                invalidateEmailDetails(queryClient, ownerId, [email.id]);
                invalidateHomeSize(queryClient, ownerId);
                break;

            case SSEventType.MAIL_RECEIVED:
            case SSEventType.MAIL_SENT:
                invalidateHomeSize(queryClient, ownerId);
                break;
        }
        invalidateMailChanged(queryClient, ownerId);
    }
}
