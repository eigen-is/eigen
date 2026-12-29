// The one icon of each mailbox, such as Spam's, for the sidebar's folder and for a button that moves mail there, such as
// Report spam. It is apart from the mailbox constants, which the server reads too and must stay free of React.

import type { StandardMailbox } from '@workspace/lib/constants/mailboxes';
import {
    MAILBOX_ARCHIVE,
    MAILBOX_DRAFTS,
    MAILBOX_INBOX,
    MAILBOX_JUNK,
    MAILBOX_SENT,
    MAILBOX_TRASH,
} from '@workspace/lib/constants/mailboxes';
import type { LucideIcon } from 'lucide-react';
import { Archive, ArchiveX, File, Folder, Inbox, Send, Trash2 } from 'lucide-react';

export const MAILBOX_ICONS: Record<StandardMailbox, LucideIcon> = {
    [MAILBOX_INBOX]: Inbox,
    [MAILBOX_SENT]: Send,
    [MAILBOX_DRAFTS]: File,
    [MAILBOX_TRASH]: Trash2,
    [MAILBOX_JUNK]: ArchiveX,
    [MAILBOX_ARCHIVE]: Archive,
};

// A mailbox the user made themselves has no special-use flag, so it reads as the plain folder it is.
export const CUSTOM_MAILBOX_ICON: LucideIcon = Folder;
