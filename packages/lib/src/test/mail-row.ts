// A message's list row as the server sends it, for a test that needs a list, a search hit or a mail event; the fields
// a test cares about override the rest.
import type { EmailSummary } from '@workspace/lib/types/mail';

export function mailRow(id: string, fields: Partial<EmailSummary> = {}): EmailSummary {
    return {
        id,
        filename: `${id}.eml`,
        subject: 'Hello',
        fromShort: 'Bob',
        fromAddress: 'bob@example.com',
        toShort: 'Me',
        toAddress: 'me@example.com',
        recipientsAll: 'me@example.com',
        textShort: '',
        date: new Date(0),
        receivedAt: new Date(0),
        isRead: false,
        isFlagged: false,
        isDraft: false,
        isReplied: false,
        hasAttachments: false,
        mailbox: 'INBOX',
        size: 1,
        ...fields,
    };
}
