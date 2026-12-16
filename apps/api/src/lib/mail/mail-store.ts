// The shapes the mail part of a Home and its Maildir store hand each other: a search, a flag, the change events
// the store surfaces and what a download of the whole mailbox reads. Only the types live here, so the domain class
// and the store don't import each other for them.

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

// A message of a mailbox download, in the folder directory it was found in. Its bytes are read only when asked for,
// and null means there is nothing to send: its file was gone by then, or went in already under another name.
export type MailExportMessage = {
    dir: string;
    id: string;
    read: () => Promise<{ modified: Date; bytes: Uint8Array } | null>;
};

// A folder directory, such as `.Sent` or the root that is the inbox, comes before the messages in it.
export type MailExportItem = { dir: string; modified: Date } | MailExportMessage;
