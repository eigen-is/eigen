// Turns a message's `.eml` bytes into the Email the mail store hands out. The index and the sync take the body-less
// parse, and only the reader's parse hands out a body: sanitized in a child process, and for a draft with its references
// read back out. The `.eml` preview parses and sanitizes on its own.

import type { Email, ParsedMail } from '@workspace/lib/types/mail';
import { isListedFile } from '@workspace/lib/types/mail';
import type { BunFile } from 'bun';
import { ApiError } from '../core/errors';
import { runMailBody } from '../document/transform/run-transform';
import { inlineCidImages, isOversizeHtml, parseMail } from './mail-parser';
import { buildRecipientSummary } from './mailutils';
import { cutDraftReferences } from './reference-links';

const UNREADABLE_DRAFT = 'This draft is too large or too complex to open here. It is kept as it is.';

// A parse knows the bytes, not the file, so the received time is the store's to add.
type ParsedEmail = Omit<Email, 'receivedAt'>;
// Everything but the reader: `html: null` by type, so an unsanitized body cannot be served by mistake.
export type IndexedEmail = ParsedEmail & { html: null };

// Throws on a genuine read or parse fault, and each caller decides the policy: a single read lets it reach a 500, and a
// sync logs it, so one bad message can't abort the batch. It never masks a fault as a missing message.
export async function parseEml(messageId: string, mailbox: string, file: BunFile): Promise<IndexedEmail> {
    return parseEmlBytes(messageId, mailbox, Buffer.from(await file.arrayBuffer()));
}

// From bytes in hand, such as those a draft save just wrote.
export function parseEmlBytes(messageId: string, mailbox: string, bytes: Buffer): IndexedEmail {
    return indexedEmailOf(messageId, mailbox, parseMail(bytes), bytes.length);
}

// From bytes parsed already, so a parse is not run twice.
export function indexedEmailOf(messageId: string, mailbox: string, parsedMail: ParsedMail, size: number): IndexedEmail {
    return { ...toEmail(messageId, mailbox, parsedMail, size), html: null };
}

// The one entry that hands out a body, sanitized: every surface that renders a message reads its result. A body that
// can't be sanitized is null, and the reader shows the text. A draft's references come out first, because the sanitize
// drops the comment they sit in, and the images go in last, so their bytes never cross to the child.
export async function parseEmlForReader(
    messageId: string,
    mailbox: string,
    bytes: Buffer,
    isDraft: boolean,
    signal?: AbortSignal,
): Promise<ParsedEmail> {
    const parsedMail = parseMail(bytes);
    const draft = isDraft ? cutDraftReferences(parsedMail.html ?? '') : undefined;
    if (draft) parsedMail.html = draft.html;
    let htmlOmitted = false;
    if (parsedMail.html) {
        const html = isOversizeHtml(parsedMail.html) ? null : await runMailBody(parsedMail.html, signal);
        // The composer would save the text over the draft's HTML, so it never gets the one without the other.
        if (html === null && isDraft) throw new ApiError(422, UNREADABLE_DRAFT);
        htmlOmitted = html === null;
        parsedMail.html = html && inlineCidImages(html, parsedMail.attachments);
    }
    const email = toEmail(messageId, mailbox, parsedMail, bytes.length);
    return { ...email, htmlOmitted, driveReferences: draft?.driveReferences };
}

function toEmail(messageId: string, mailbox: string, parsedMail: ParsedMail, size: number): ParsedEmail {
    const { toShort, toAddress, recipientsAll } = buildRecipientSummary(parsedMail.to, parsedMail.cc);

    return {
        ...parsedMail,
        subject: parsedMail.subject ?? '',
        date: parsedMail.date ?? new Date(),
        id: messageId,
        mailbox,
        size,
        isRead: false,
        isFlagged: false,
        isDraft: false,
        isReplied: false,
        hasAttachments: parsedMail.attachments.some(isListedFile),
        fromShort: parsedMail.from?.value[0]?.name || parsedMail.from?.value[0]?.address || 'Unknown',
        fromAddress: parsedMail.from?.value[0]?.address || '',
        toShort,
        toAddress,
        recipientsAll,
        textShort: parsedMail.text || '',
    };
}
