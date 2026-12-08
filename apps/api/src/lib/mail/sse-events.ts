// Builds the mail events, which name a message and its mailbox, and for any change but a delete carry the message's
// list row. The Mail domain sends one for each change it makes and for each change its folder sync finds on disk.

import type { EmailSummary } from '@workspace/lib/types/mail';
import type { SSEventMailChanged, SSEventMailDeleted } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';

// A move's event names the mailbox the message left; every other names the one it is in.
export function buildMailEvent(
    type: SSEventMailChanged['type'],
    email: EmailSummary,
    mailbox = email.mailbox,
): SSEventMailChanged {
    return { type, mail: { messageId: email.id, mailbox, email } };
}

export function buildMailDeletedEvent(messageId: string, mailbox: string): SSEventMailDeleted {
    return { type: SSEventType.MAIL_DELETED, mail: { messageId, mailbox } };
}
