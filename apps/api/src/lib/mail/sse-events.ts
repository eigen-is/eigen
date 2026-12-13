// Builds the mail events, which name the account the mail is in: a delete names the message, and any other change
// carries the message's list row. The Mail domain sends one for each change it makes and for each change its folder
// sync finds on disk.

import type { EmailSummary } from '@workspace/lib/types/mail';
import type { SSEventMailChanged, SSEventMailDeleted } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';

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
