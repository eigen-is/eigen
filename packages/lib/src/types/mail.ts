// The shapes the mail app and its API share: an address, a parsed message and its list row, a draft and what a save and
// a send answer. The routes return them and the mail hooks read them. A few rules on them live here too, such as
// the name a part goes by, so the server and the reader agree.

import type { ImipMethod } from './calendar';
import type { AttachmentReference } from './drive-reference';
import { isIcsMime } from './file-kinds';
import type { Reference } from './owner';

export type EmailAddress = {
    address?: string | undefined;
    name: string;
    group?: EmailAddress[] | undefined;
};

export type AddressObject = {
    value: EmailAddress[];
    text: string;
};

// A text/calendar attachment, summarized by the API when the message is read.
export type CalendarInvite = {
    method: ImipMethod;
    // The message lists the reader as an attendee, or is a CANCEL that lists nobody, so delivery acts on it for them.
    forRecipient: boolean;
    // Delivery kept a REQUEST off the calendar because it could not verify the sender, and the calendar holds no event
    // with its UID from elsewhere. Only a message's detail fills this.
    senderUnverified?: boolean;
    uid: string;
    summary: string;
    startTime: Date;
    endTime: Date;
    allDay: boolean;
    timezone: string | null;
    location: string | null;
    organizer: { email: string; name?: string } | null;
};

export type Attachment = {
    contentType: string;
    filename?: string | undefined;
    content: Uint8Array;
    // Raw position in the message's part list. Every part route addresses a part by it.
    index: number;
    // Byte length of content; the detail payload blanks content, so the compose UI reads this instead.
    size: number;
    // The charset the part declares, kept for text parts: the bytes are not UTF-8 unless they say so.
    charset?: string;
    // What a `cid:` reference in the HTML body names the part by.
    contentId?: string | undefined;
    calendarMethod?: ImipMethod;
    // The invitation sent as the body, which a calendar file in the same message repeats.
    invitationBody?: boolean;
    // Set on text/calendar attachments in the message-detail payload; null = unparseable or too large.
    calendarInvite?: CalendarInvite | null;
};

// The one name for a part (chip, Content-Disposition, saved file); sender-written, so basename only.
export function mailAttachmentName(att: Pick<Attachment, 'filename' | 'contentType'>, index: number): string {
    const name = (att.filename ?? '').replace(/\p{Cc}/gu, '').replace(/^.*[/\\]/, '');
    return name || `attachment-${index + 1}${isCalendarPart(att) ? '.ics' : ''}`;
}

// The one test for "this part is an invitation".
export function isCalendarPart(att: Pick<Attachment, 'contentType'>): boolean {
    return isIcsMime(att.contentType);
}

// The one test for "a list of files shows this part", so a message's chips, its forward and its paperclip agree.
export function isListedFile(att: Pick<Attachment, 'invitationBody'>): boolean {
    return !att.invitationBody;
}

export type ParsedMail = {
    attachments: Attachment[];
    html: string | null;
    text?: string | undefined;
    subject?: string | undefined;
    references?: string[] | string | undefined;
    date?: Date | undefined;
    to?: AddressObject | AddressObject[] | undefined;
    from?: AddressObject | undefined;
    cc?: AddressObject | AddressObject[] | undefined;
    bcc?: AddressObject | AddressObject[] | undefined;
    replyTo?: AddressObject | undefined;
    messageId?: string | undefined;
    inReplyTo?: string | undefined;
    // The message a draft answers, by its id here. Read off the message, so it can name anything or nothing.
    repliedToId?: string | undefined;
    // Raw `Authentication-Results` header values, topmost first.
    authenticationResults?: string[] | undefined;
    // rspamd's spam verdict on the message's own headers.
    spam?: boolean | undefined;
    // The envelope sender our MTA wrote, `''` for a bounce, and whether a program or a list sent it.
    returnPath?: string | undefined;
    automated?: boolean | undefined;
};

export type EmailSummary = {
    id: string;
    subject: string;
    fromShort: string;
    fromAddress: string;
    toShort: string;
    toAddress: string;
    recipientsAll: string;
    textShort: string;
    // When the sender says it was sent, from its Date header.
    date: Date;
    // When it reached this mailbox: its file's mtime, which IMAP reports as its internal date.
    receivedAt: Date;
    isRead: boolean;
    isFlagged: boolean;
    isDraft: boolean;
    isReplied: boolean;
    hasAttachments: boolean;
    mailbox: string;
    size: number;
};

// The list pages newest first by received time, then by id, so a page after this one starts past its last row: its
// received time in epoch milliseconds and its id.
export type MailPageCursor = { beforeReceivedAt: number; beforeId: string };

// The cursor is null on the list's last page. A patch can empty a page that isn't, so its row count can't tell.
export type MailboxPage = { emails: EmailSummary[]; nextCursor: MailPageCursor | null };

export type RecipientSummary = Pick<EmailSummary, 'toShort' | 'toAddress' | 'recipientsAll'>;

// The flags a message's file name carries, which the list row shows.
export type EmailFlags = Pick<EmailSummary, 'isRead' | 'isFlagged' | 'isDraft' | 'isReplied'>;

export type Email = ParsedMail &
    EmailSummary & {
        // Only a draft's read fills this. A sent or received message shows them as links in its body.
        driveReferences?: AttachmentReference[];
        // Only a read of the body fills this: the message has HTML, but it can't be shown, so `html` is null.
        htmlOmitted?: boolean;
        // The member the From address names, when the server could tell; a message without it shows no member.
        senderRef?: Reference;
    };

export type MaildirMailbox = {
    path: string;
    flags: string[];
    total: number;
    unread: number;
};

export type EmailDraft = Omit<Email, 'to' | 'cc' | 'bcc'> & {
    to?: AddressObject;
    cc?: AddressObject;
    bcc?: AddressObject;
};

// Our own serializer writes a draft's to, cc and bcc as one AddressObject each, which TS can't infer from isDraft.
export function isEmailDraft(email: Email | null | undefined): email is EmailDraft {
    return !!email?.isDraft;
}

// A send's draft, plus the addresses whose own copy failed when only some did.
export type SentMailResult = EmailDraft & { failedRecipients?: string[] };

// What importing one `.eml` yields: the message it became, by the id every other mail route addresses.
export type ImportMailResult = { id: string };

export type NewDraft = {
    id?: string;
    subject?: string;
    text?: string;
    html?: string;
    from?: AddressObject;
    to?: AddressObject;
    cc?: AddressObject;
    bcc?: AddressObject;
    messageId?: string;
    inReplyTo?: string;
    references?: string[] | string;
    driveReferences?: AttachmentReference[];
    // The message this one answers, marked replied once it is sent.
    repliedToId?: string;
};

export type DraftInput = Pick<
    NewDraft,
    'from' | 'to' | 'cc' | 'bcc' | 'subject' | 'text' | 'html' | 'inReplyTo' | 'references'
>;

// Sent with a draft save: staged uploads to embed and parsed attachments to keep.
export type DraftUpdateOptions = {
    tempAttachmentIds?: string[];
    // The parts that stay, by name and size, so a list sent twice keeps the same parts. Left out, every part stays.
    keepAttachments?: Pick<AttachmentMeta, 'filename' | 'size'>[];
};

// Sent with a send: the parts its composer shows, and the linked documents to share with the recipients.
export type SendDraftOptions = Pick<DraftUpdateOptions, 'keepAttachments'> & { grantAccessRefIds?: string[] };

export type DraftAttachmentUpload = {
    tempId: string;
    filename: string;
    size: number;
    contentType: string;
};

export type AttachmentMeta = {
    // Stable client-side identity for React keys.
    key: string;
    // Present while the binary is still staged on the server and not yet embedded in the draft EML.
    tempId?: string;
    filename: string;
    size: number;
    contentType: string;
    // Blob URL for local image thumbnails — not sent to the server.
    localUrl?: string;
};
