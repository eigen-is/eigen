// The shapes the mail part of a Home and its Maildir store hand each other: a search, a flag and the
// change events the store surfaces. Only the types live here, so the domain class and the store don't
// import each other for them.

import type { EmailSummary } from '@workspace/lib/types/mail';

export type MailSearchOptions = {
    q: string;
    limit: number;
    mailboxes?: string[];
    from?: string;
    to?: string;
};

export type MailFlag = 'seen' | 'replied' | 'flagged' | 'draft' | 'trashed' | 'forwarded';

// Each message as the list shows it after the change; a move also names the mailbox it left.
export type MailStoreEvents = {
    received: (email: EmailSummary, isNew: boolean) => void;
    flagsChanged: (email: EmailSummary) => void;
    moved: (email: EmailSummary, fromMailbox: string) => void;
    deleted: (messageId: string, mailbox: string) => void;
};
