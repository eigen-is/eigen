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

// A message a move or a flag change renamed, as it is now, and the mailbox it was in.
export type RenamedMessage = { email: EmailSummary; from: string };

// A chunk of messages at a time, each as the list shows it after the change, so a sync of thousands asks once per
// chunk what the change means, such as whether the inbox is read.
export type MailStoreEvents = {
    received: (emails: readonly EmailSummary[], isNew: boolean) => void;
    flagsChanged: (emails: readonly EmailSummary[]) => void;
    moved: (moved: readonly RenamedMessage[]) => void;
    deleted: (messages: readonly Pick<EmailSummary, 'id' | 'mailbox'>[]) => void;
};
