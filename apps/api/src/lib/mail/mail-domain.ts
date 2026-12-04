// Mail is the mail part of a user's Home: the inbox, folders, drafts and sending, as the mail routes
// and the mail app use them. It keeps the messages in a mail store and turns the changes the store
// discovers, such as new mail arriving, into live updates and notifications for the user. Arriving mail
// lands in the inbox, or in Junk when the spam filter marked it, and a move can teach that filter.

import {
    canonicalMailbox,
    MAILBOX_DRAFTS,
    MAILBOX_INBOX,
    MAILBOX_JUNK,
    MAILBOX_SENT,
} from '@workspace/lib/constants/mailboxes';
import { NEW_MAIL_TAG } from '@workspace/lib/notification/tags';
import type {
    Attachment,
    DraftAttachmentUpload,
    DraftUpdateOptions,
    Email,
    EmailDraft,
    EmailSummary,
    ImportMailResult,
    MaildirMailbox,
    NewDraft,
    SentMailResult,
    SpamTraining,
} from '@workspace/lib/types/mail';
import { isCalendarPart, isEmailDraft, mailAttachmentName } from '@workspace/lib/types/mail';
import type { SSEventMail } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { processInboundImip, summarizeCalendarInvite } from '../calendar/imip';
import { enforceHomeDataQuota } from '../config/enforcement';
import { isDemo, isMailAppEnabled, isSpamFilterEnabled } from '../config/env';
import { getMailDomain, isMemberDomainAddress } from '../config/server-config';
import { ApiError, isSafePathSegment, NOT_AN_EMAIL_FILE, payloadTooLarge } from '../core';
import type { Home } from '../home';
import { renderAttachmentLinksText } from '../mailer/mail-template';
import type { OutboundMail } from '../mailer/mailer';
import { sendMail } from '../mailer/mailer';
import { MaxFileSizeExceededError, parseMultipartRequest } from '../multipart';
import type { StorageFile } from '../storage';
import { streamStorageFile } from '../storage';
import { grantAccessForReferences } from './access-grants';
import { verifyImipSender } from './imip-auth';
import type { PartHeaders } from './mail-parser';
import { parseMail, parseRootHeaders, splitMime } from './mail-parser';
import type { MailSearchOptions } from './mail-store';
import type { MaildirStore } from './maildir-store';
import type { EmlAttachment } from './mailfile';
import { createEmlContent } from './mailfile';
import { createUniqueMessageId } from './mailutils';
import { MAX_PERSONALISED_SEND_BYTES } from './recipients';
import { appendDraftReferences, appendReferenceLinks } from './reference-links';
import { learn } from './rspamd';
import { draftToOutboundMail } from './sender';
import { buildMailEvent } from './sse-events';
import { welcomeMail } from './welcome';

// A blank id normalizes to undefined, so `?? createUniqueMessageId()` bakes a `Message-ID: <@domain>` into the EML.
// Folded to NFC first, the rule `isSafePathSegment` is written for: one spelling reaches the filesystem.
function draftIdOf(email: NewDraft): string | undefined {
    const id = email.id?.trim().normalize('NFC') || undefined;
    if (id && !isSafePathSegment(id)) throw new ApiError(400, `Invalid draft id: ${id}`);
    return id;
}

// An answer to the browser names a part and its size. The bytes come from the part's own route, because the browser's
// query cache keeps the answer.
function blankAttachmentBytes<T extends Pick<Email, 'attachments'>>(email: T): T {
    for (const a of email.attachments) a.content = Buffer.alloc(0);
    return email;
}

export class Mail {
    private learning: Promise<void> = Promise.resolve();

    public constructor(
        public readonly home: Home,
        private store: MaildirStore,
    ) {}

    public async init(): Promise<void> {
        const isNew = await this.store.init({
            received: (email, isNewMessage) => {
                this.emit(SSEventType.MAIL_RECEIVED, { messageId: email.id, mailbox: email.mailbox });
                if (isNewMessage && email.fromShort && email.mailbox !== MAILBOX_JUNK) {
                    this.home.notifications.persist({
                        type: 'mail',
                        title: `New mail from ${email.fromShort}`,
                        body: email.subject || '(no subject)',
                        tag: NEW_MAIL_TAG,
                        coalesce: true,
                        details: {
                            mailId: email.id,
                            snippet: email.textShort ? email.textShort.slice(0, 120) : undefined,
                        },
                    });
                }
            },
            flagsChanged: (messageId, mailbox) => {
                this.emit(SSEventType.MAIL_FLAGS_CHANGED, { messageId, mailbox });
                this.readNotificationOnceInboxRead();
            },
            deleted: (messageId, mailbox) => {
                this.emit(SSEventType.MAIL_DELETED, { messageId, mailbox });
                this.readNotificationOnceInboxRead();
            },
        });
        // Every user Home has a Mail, and with mail off it seeds and cleans nothing. Its folder watchers start
        // only when somebody has the home open in a tab (watchFolders).
        if (!isMailAppEnabled()) return;
        if (isNew) {
            const welcome = await welcomeMail(this.home.user.name, this.home.user.email);
            // Seeded, not delivered: the first sync indexes it without announcing new mail.
            if (welcome) await this.store.append(MAILBOX_INBOX, welcome, { skipReconcile: true, arrival: false });
        }
        this.store.cleanupStaleTemps().catch((err) => console.error('mail: stale temp cleanup failed', err));
    }

    private emit(type: SSEventMail['type'], mail: SSEventMail['mail']): void {
        this.home.broadcast(buildMailEvent(type, mail));
    }

    private readNotificationOnceInboxRead(): void {
        if (this.store.unreadCount(MAILBOX_INBOX) === 0) this.home.notifications.markReadByTag(NEW_MAIL_TAG);
    }

    public async size(): Promise<number> {
        return this.store.size();
    }

    public search(opts: MailSearchOptions): EmailSummary[] {
        if (!isMailAppEnabled()) return [];
        // The FTS mailbox filter matches the stored value exactly, so any caller casing is canonicalised first.
        const mailboxes = opts.mailboxes?.map(canonicalMailbox);
        return this.store.search({ ...opts, mailboxes });
    }

    // -- Mailbox operations --

    public async mailboxesList(): Promise<MaildirMailbox[]> {
        return this.store.mailboxesList();
    }

    public async mailboxDeliver(message: Buffer, receivedAt?: Date): Promise<string> {
        let spam = false;
        if (isSpamFilterEnabled()) {
            // The root headers alone, and Junk when even they don't read: spam must not escape Junk by failing a parse.
            try {
                spam = parseRootHeaders(message).spam;
            } catch (error) {
                console.error('mail: reading the spam verdict failed, so the message goes to Junk', error);
                spam = true;
            }
        }
        const uniqueId = await this.store.append(spam ? MAILBOX_JUNK : MAILBOX_INBOX, message, { receivedAt });
        // An invitation held in Junk waits for Not spam.
        if (spam) return uniqueId;

        // Awaited, so an invitation's event exists before the app asks for it.
        await this.actOnInvitation(message).catch((error) => console.error('iMIP processing failed:', error));

        return uniqueId;
    }

    // No invitation runs on import: the file carries no DKIM verdict this server recorded.
    public async messageImport(bytes: Buffer): Promise<ImportMailResult> {
        // The sync after the append parses the message anyway, so only the headers are split here.
        let headers: PartHeaders;
        try {
            headers = splitMime(bytes).headers;
        } catch {
            throw new ApiError(400, NOT_AN_EMAIL_FILE);
        }
        // Any bytes parse as a body. Only an envelope header makes them a message.
        if (!headers.from && !headers.date && headers.subject === undefined && !headers.messageId) {
            throw new ApiError(400, NOT_AN_EMAIL_FILE);
        }
        await enforceHomeDataQuota(this.home.user.id, bytes.byteLength);

        // The file's mtime is when IMAP says it arrived: the last server's stamp, else the sender's, else now.
        const receivedAt = [headers.receivedDate, headers.date].find(
            (date) => date && date.getTime() >= 0 && date.getTime() <= Date.now(),
        );
        const id = await this.store.append(MAILBOX_INBOX, bytes, { arrival: false, receivedAt });
        return { id };
    }

    public async mailboxGet(
        mailbox: string,
        opts?: { limit?: number; beforeReceivedAt?: number; beforeId?: string },
    ): Promise<EmailSummary[]> {
        const { limit = 200, beforeReceivedAt, beforeId } = opts ?? {};
        // Half a cursor, such as a tab on an older build sends, would serve the first page over and over.
        if ((beforeReceivedAt === undefined) !== (beforeId === undefined)) {
            throw new ApiError(400, 'A page cursor needs both beforeReceivedAt and beforeId');
        }
        const before =
            beforeReceivedAt !== undefined && beforeId !== undefined
                ? { receivedAt: new Date(beforeReceivedAt), id: beforeId }
                : undefined;
        return this.store.listMessages(canonicalMailbox(mailbox), { limit, before });
    }

    // -- Message operations --

    public async messageGet(messageId: string): Promise<Email | null> {
        const message = await this.store.getMessage(messageId);
        if (!message) return null;

        // Summarize invite parts while the parsed content is still in memory, then blank it.
        for (const a of message.attachments) {
            if (isCalendarPart(a)) {
                a.calendarInvite = summarizeCalendarInvite(a);
            }
        }
        blankAttachmentBytes(message);

        return message;
    }

    public async messageGetFile(messageId: string): Promise<ArrayBuffer> {
        return this.store.getRawMessage(messageId);
    }

    public messageGetSummary(messageId: string): EmailSummary | undefined {
        return this.store.getSummary(messageId);
    }

    public async messageGetAttachment(messageId: string, index: number): Promise<Attachment> {
        const attachments = await this.store.getAttachments(messageId);
        if (index < 0 || index >= attachments.length) {
            throw new ApiError(404, `Attachment ${index} not found for message '${messageId}'`);
        }
        return attachments[index];
    }

    public async messageGetAttachments(messageId: string): Promise<Attachment[]> {
        return this.store.getAttachments(messageId);
    }

    public async messageDelete(messageId: string): Promise<void> {
        const email = this.store.getSummary(messageId);
        if (!email) throw new ApiError(404, `Message '${messageId}' not found`);

        await this.store.delete(messageId);

        this.emit(SSEventType.MAIL_DELETED, { messageId, mailbox: email.mailbox });
        this.readNotificationOnceInboxRead();
    }

    public async messageMove(messageId: string, targetMailbox: string, train?: SpamTraining): Promise<void> {
        targetMailbox = canonicalMailbox(targetMailbox);
        const email = this.store.getSummary(messageId);
        if (!email) throw new ApiError(404, `Message '${messageId}' not found`);

        // Only a move into or out of Junk says what the user thinks of a message.
        const fromJunk = email.mailbox === MAILBOX_JUNK;
        const toJunk = targetMailbox === MAILBOX_JUNK;
        const learnAs = fromJunk !== toJunk && train === (toJunk ? 'spam' : 'ham') ? train : undefined;
        if (train && !learnAs) console.info(`rspamd: not learning a move from ${email.mailbox} to ${targetMailbox}`);

        // Not spam lets through what delivery held back. The user's move never depends on it: a failure is logged.
        if (learnAs === 'ham' && targetMailbox === MAILBOX_INBOX) {
            await this.store
                .getRawMessage(messageId)
                .then((bytes) => this.actOnInvitation(Buffer.from(bytes)))
                .catch((error) => console.error('iMIP processing failed:', error));
        }

        await this.store.move(messageId, targetMailbox);

        this.emit(SSEventType.MAIL_MOVED, { messageId, mailbox: email.mailbox, toMailbox: targetMailbox });
        this.readNotificationOnceInboxRead();
        // One learn at a time, in the order of the moves, so a report and its quick undo reach rspamd as the user
        // said them. Nothing waits for it, and each reads its message only on its turn, so a long queue holds ids.
        if (learnAs && isSpamFilterEnabled()) {
            this.learning = this.learning
                .then(async () => learn(await this.store.getRawMessage(messageId), learnAs))
                .catch((error) => console.error(`rspamd: reading message ${messageId} to learn it failed`, error));
        }
    }

    // The verdict is read from our own MTA's header, so it holds only for mail this server delivered.
    private async actOnInvitation(message: Buffer): Promise<void> {
        const parsed = parseMail(message);
        if (!parsed.attachments.some(isCalendarPart)) return;
        const from = parsed.from?.value?.[0]?.address?.toLowerCase() ?? null;
        const verdict = verifyImipSender(parsed.authenticationResults, getMailDomain(), from?.split('@')[1] ?? null);
        await processInboundImip(this.home, parsed, verdict);
    }

    public async messageCopy(messageId: string, targetMailbox: string): Promise<void> {
        targetMailbox = canonicalMailbox(targetMailbox);
        if (!this.store.getSummary(messageId)) throw new ApiError(404, `Message '${messageId}' not found`);
        if (!(await this.store.mailboxExists(targetMailbox))) {
            throw new ApiError(404, `Target mailbox '${targetMailbox}' not found`);
        }

        // Raw bytes, not a `.text()` round-trip: decoding corrupts non-UTF-8 mail, and a copy is not mail arriving.
        const [bytes, receivedAt] = await Promise.all([
            this.store.getRawMessage(messageId),
            this.store.getReceivedAt(messageId),
        ]);
        await this.store.append(targetMailbox, Buffer.from(bytes), { arrival: false, receivedAt });
    }

    public async messageSetRead(messageId: string, read: boolean): Promise<void> {
        const email = this.store.getSummary(messageId);
        if (!email) throw new ApiError(404, `Message '${messageId}' not found`);

        await this.store.setFlags(messageId, { seen: read });
        this.emit(SSEventType.MAIL_READ_CHANGED, { messageId, mailbox: email.mailbox });
        this.readNotificationOnceInboxRead();
    }

    public async messageSetFlagged(messageId: string, flagged: boolean): Promise<void> {
        const email = this.store.getSummary(messageId);
        if (!email) throw new ApiError(404, `Message '${messageId}' not found`);

        await this.store.setFlags(messageId, { flagged });
        this.emit(SSEventType.MAIL_FLAGS_CHANGED, { messageId, mailbox: email.mailbox });
    }

    public async messageSetReplied(messageId: string): Promise<void> {
        const email = this.store.getSummary(messageId);
        if (!email) throw new ApiError(404, `Message '${messageId}' not found`);
        await this.markReplied(messageId, email.mailbox);
    }

    private async markReplied(messageId: string, mailbox: string): Promise<void> {
        await this.store.setFlags(messageId, { replied: true });
        this.emit(SSEventType.MAIL_FLAGS_CHANGED, { messageId, mailbox });
    }

    // -- Draft & Send --

    public async messageHandleDraft(email: NewDraft, options: DraftUpdateOptions = {}): Promise<EmailDraft> {
        return blankAttachmentBytes(await this.writeDraft(email, options));
    }

    // The request is the whole draft: a field it leaves out is cleared. Only the attachments live on the server alone,
    // so it names the parts to keep.
    private async writeDraft(email: NewDraft, options: DraftUpdateOptions): Promise<EmailDraft> {
        const user = this.home.user;
        const existingId = draftIdOf(email);

        const attachments: EmlAttachment[] = [];
        // No row means an IMAP client replaced this draft under another id. This save writes the old id again, and the
        // user sees two drafts with neither lost.
        if (existingId && this.store.getSummary(existingId)) {
            const keep = options.keepAttachments && [...options.keepAttachments];
            for (const a of await this.store.getAttachments(existingId)) {
                const filename = mailAttachmentName(a, a.index);
                if (keep) {
                    const named = keep.findIndex((k) => k.filename === filename && k.size === a.size);
                    if (named < 0) continue;
                    keep.splice(named, 1);
                }
                attachments.push({ filename, content: Buffer.from(a.content), contentType: a.contentType });
            }
        }
        for (const tempId of options.tempAttachmentIds ?? []) {
            const temp = await this.store.readDraftTempFile(tempId);
            if (!temp) throw new ApiError(404, `Temp attachment '${tempId}' not found`);
            attachments.push({ filename: temp.filename, content: temp.content, contentType: temp.contentType });
        }

        const newId = existingId ?? createUniqueMessageId();
        const cleanHtml = email.html || '';
        const driveReferences = email.driveReferences ?? [];
        const emlContent = await createEmlContent({
            id: newId,
            subject: email.subject || '',
            from: { value: [{ address: user.email, name: user.name }], text: user.email },
            to: email.to,
            cc: email.cc,
            bcc: email.bcc,
            // MailComposer leaves an empty text part out, and the parser would then derive the text from the pills.
            text: email.text || ' ',
            html: appendDraftReferences(cleanHtml, driveReferences),
            date: new Date(),
            inReplyTo: email.inReplyTo,
            references: email.references,
            repliedToId: email.repliedToId,
            attachments,
        });

        // Persist under the id baked into the EML header: a minted id leaves the wire Message-ID out of sync with the Sent EML.
        const saved = await this.store.saveDraft(emlContent, newId);
        // saveDraft always writes the D flag. The guard carries that rule into the type.
        if (!isEmailDraft(saved)) throw new Error(`Draft '${saved.id}' was saved without the draft flag`);

        for (const tempId of options.tempAttachmentIds ?? []) {
            await this.store.cleanupDraftTemp(tempId);
        }

        this.emit(SSEventType.MAIL_DRAFT_UPDATED, { messageId: saved.id, mailbox: MAILBOX_DRAFTS });

        // What the composer sent, not the file's copy of it: the file's holds the pills, which a send draws afresh.
        saved.html = cleanHtml;
        saved.text = email.text || '';
        saved.driveReferences = driveReferences;
        return saved;
    }

    public async uploadDraftAttachment(request: Request, maxSize: number): Promise<DraftAttachmentUpload> {
        try {
            const events = parseMultipartRequest(request, { maxFileSize: maxSize });
            for await (const event of events) {
                if (event.type !== 'part' || !event.filename) continue;
                return await this.store.persistDraftTemp(
                    async (writer) => {
                        // Advances the same generator: drains this part's body, then stops.
                        for await (const next of events) {
                            if (next.type === 'chunk') writer.write(next.data);
                            else if (next.type === 'end') return next.size;
                        }
                        return 0; // unreachable: the parser emits 'end' or throws
                    },
                    event.filename,
                    event.mediaType || 'application/octet-stream',
                );
            }
        } catch (e) {
            if (e instanceof MaxFileSizeExceededError) throw payloadTooLarge();
            throw e;
        }

        throw new ApiError(400, 'No file in request');
    }

    public async stageDriveAttachment(
        source: StorageFile,
        filename: string,
        contentType: string,
        maxSize: number,
    ): Promise<DraftAttachmentUpload> {
        // The route already checked the drive size, so the cap is only for a source that grows mid-read.
        return this.store.persistDraftTemp(
            (writer) => {
                let size = 0;
                return streamStorageFile(source, (chunk) => {
                    size += chunk.byteLength;
                    if (size > maxSize) throw payloadTooLarge();
                    writer.write(chunk);
                });
            },
            filename,
            contentType,
        );
    }

    public async messageSend(
        mailToSend: NewDraft,
        options?: { grantAccessRefIds?: string[] },
    ): Promise<SentMailResult> {
        // The save hands back the parts' bytes for SMTP, and From pinned to the account.
        const mail = await this.writeDraft(mailToSend, {});
        const message = draftToOutboundMail(mail, this.home.user.email);
        const allRecipients = [...message.to, ...(message.cc ?? []), ...(message.bcc ?? [])];

        // Pre-bake bodies: a guest's copy personalises its links off this base, the members' copy bakes bare ones.
        const refs = mail.driveReferences ?? [];
        const baseHtml = message.html || '';
        const baseText = message.text;

        // Links count as content, so a ref-only send is legitimate and only an empty subject, body and ref list is refused.
        if (!message.subject.trim() && !message.text.trim() && !message.html && !refs.length) {
            throw new ApiError(400, 'Cannot send email with empty subject and body');
        }
        if (!allRecipients.length) throw new ApiError(400, 'Add at least one recipient');

        // A demo box has no MTA: fail loudly rather than pretend to send, with the message kept in Drafts.
        if (isDemo()) {
            throw new ApiError(
                403,
                'This is a shared demo, so outgoing email is turned off. Your message is saved in Drafts.',
            );
        }

        // After the demo guard and before delivery, so a failed grant stops the send. Only To and Cc addresses get
        // access.
        if (options?.grantAccessRefIds?.length) {
            await grantAccessForReferences(
                this.home.user,
                refs,
                options.grantAccessRefIds,
                [...message.to, ...(message.cc ?? [])].map((a) => a.address),
            );
        }

        const guests = allRecipients.filter((r) => !isMemberDomainAddress(r.address));
        const failedRecipients: string[] = [];

        // Personalising re-sends every attachment per guest, so an unbounded fan-out stalls the MTA and the browser.
        const fanOutBytes =
            guests.length * (message.attachments ?? []).reduce((sum, a) => sum + Buffer.byteLength(a.content), 0);

        if (!refs.length || !guests.length || fanOutBytes > MAX_PERSONALISED_SEND_BYTES) {
            // One send with bare links, no per-recipient envelope.
            message.html = appendReferenceLinks(baseHtml, refs);
            message.text = baseText + renderAttachmentLinksText(refs);
            if (!(await sendMail(message))) {
                throw new ApiError(500, 'Failed to send email');
            }
        } else {
            // One SMTP envelope per guest, so a leaked `?email=` link can never reach the wrong person.
            const { bcc: _bcc, ...base } = message;
            const buildCopy = (
                recipientEmail: string | undefined,
                envelopeTo: string[],
            ): OutboundMail & { envelope: NonNullable<OutboundMail['envelope']> } => ({
                ...base,
                html: appendReferenceLinks(baseHtml, refs, recipientEmail),
                text: baseText + renderAttachmentLinksText(refs, recipientEmail),
                envelope: { to: envelopeTo },
            });

            const copies: ReturnType<typeof buildCopy>[] = [];
            const members = allRecipients.filter((r) => isMemberDomainAddress(r.address)).map((r) => r.address);
            if (members.length) copies.push(buildCopy(undefined, members));
            for (const guest of guests) {
                copies.push(buildCopy(guest.address, [guest.address]));
            }

            let anyAccepted = false;
            for (const copy of copies) {
                if (await sendMail(copy)) anyAccepted = true;
                else failedRecipients.push(...copy.envelope.to);
            }
            if (!anyAccepted) {
                throw new ApiError(500, 'Failed to send email');
            }
        }

        await this.store.move(mail.id, MAILBOX_SENT, { draft: false });
        this.emit(SSEventType.MAIL_MOVED, { messageId: mail.id, mailbox: MAILBOX_DRAFTS, toMailbox: MAILBOX_SENT });
        this.emit(SSEventType.MAIL_SENT, { messageId: mail.id, mailbox: MAILBOX_SENT });

        // The mail is out: a reply mark that fails to stick must not fail the send, or a retry sends it twice.
        const answered = mail.repliedToId ? this.store.getSummary(mail.repliedToId) : undefined;
        if (answered) {
            await this.markReplied(answered.id, answered.mailbox).catch((err) =>
                console.error('mail: marking the answered message failed', err),
            );
        }

        blankAttachmentBytes(mail);
        return failedRecipients.length ? { ...mail, failedRecipients } : mail;
    }

    // A home opened only to deliver a notification or a share needs no watchers, and on macOS each one
    // blocks the event loop for longer the more the process already holds.
    public async watchFolders(): Promise<void> {
        if (!isMailAppEnabled()) return;
        await this.store.watch();
    }

    public async destruct(): Promise<void> {
        await this.store.unwatch();
        return this.store.destruct();
    }
}
