// Builds the mail events, which name the account the mail is in: a delete names the message, and any other change
// carries the message's list row. The Mail domain sends one for each change it makes and for each change its folder
// sync finds on disk. A batch of more than MAX_ROW_EVENTS sends the one account event instead.

import type { EmailSummary } from '@workspace/lib/types/mail';
import type { SSEventMailAccountChanged, SSEventMailChanged, SSEventMailDeleted } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';

// One page of the list. Patching a larger batch keeps a tab about as busy as refetching the pages it has loaded, and
// each row of a team's mail goes to every member online.
export const MAX_ROW_EVENTS = 200;

export function buildMailEvent(
    type: SSEventMailChanged['type'],
    ownerId: string,
    email: EmailSummary,
): SSEventMailChanged {
    return { type, ownerId, email };
}

export function buildMailDeletedEvent(ownerId: string, messageId: string): SSEventMailDeleted {
    return { type: SSEventType.MAIL_DELETED, ownerId, messageId };
}

export function buildMailAccountChangedEvent(ownerId: string): SSEventMailAccountChanged {
    return { type: SSEventType.MAIL_ACCOUNT_CHANGED, ownerId };
}
