// Builds the mail events, which name a message and its mailbox. The Mail domain sends one for each change
// it makes and for each change its folder sync finds on disk. A flag change also carries the flags.

import type { EmailFlags } from '@workspace/lib/types/mail';
import type { SSEventMail } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';

type SSEventMailNamed = Exclude<SSEventMail, { type: typeof SSEventType.MAIL_FLAGS_CHANGED }>;

export function buildMailEvent(type: SSEventMailNamed['type'], mail: SSEventMailNamed['mail']): SSEventMail {
    return { type, mail };
}

export function buildMailFlagsEvent(messageId: string, mailbox: string, flags: EmailFlags): SSEventMail {
    return { type: SSEventType.MAIL_FLAGS_CHANGED, mail: { messageId, mailbox, flags } };
}
