// Mail is the mail part of a Home, a user's or a team's: the inbox, folders, drafts and sending, as the mail routes
// and the mail app use them. It keeps the messages in a mail store and turns the changes the store
// discovers, such as new mail arriving, into live updates and, for a user, notifications. Arriving mail
// lands in the inbox, or in Junk when the spam filter marked it, and may get the person's away reply. A move can teach
// that filter.

import { MAIL_PAGE_SIZE } from '@workspace/lib/constants/mail';
import {
    canonicalMailbox,
    canReportSpam,
    MAILBOX_INBOX,
    MAILBOX_JUNK,
    MAILBOX_SENT,
} from '@workspace/lib/constants/mailboxes';
import { NEW_MAIL_TAG } from '@workspace/lib/notification/tags';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type {
    Attachment,
    CalendarInvite,
    DraftAttachmentUpload,
    DraftUpdateOptions,
    Email,
    EmailDraft,
    EmailSummary,
    ImportMailResult,
    MailboxPage,
    MaildirMailbox,
    NewDraft,
    ParsedMail,
    SendDraftOptions,
    SentMailResult,
} from '@workspace/lib/types/mail';
import { isCalendarPart, isEmailDraft, mailAttachmentName } from '@workspace/lib/types/mail';
import { parseReference } from '@workspace/lib/types/owner';
import type { SSEventMail } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { addressDomain, truncateText, wireAddress } from '@workspace/lib/validation';
import { processInboundImip, summarizeCalendarInvite } from '../calendar/imip';
import { enforceHomeDataQuota } from '../config/enforcement';
import { isDemo, isSpamFilterEnabled } from '../config/env';
import { getMailDomain, isHostedAddress, isMemberDomainAddress } from '../config/server-config';
import { ApiError, isSafePathSegment, NOT_AN_EMAIL_FILE, payloadTooLarge } from '../core';
import { loadedReaders } from '../drive/sse-events';
import type { Home } from '../home';
import { broadcastToHomes } from '../home/home-relay';
import { renderAttachmentLinksText } from '../mailer/mail-template';
import type { OutboundMail } from '../mailer/mailer';
import { trySendMail } from '../mailer/mailer';
import { MaxFileSizeExceededError, parseMultipartRequest } from '../multipart';
import type { StorageFile } from '../storage';
import { streamStorageFile } from '../storage';
import type { User } from '../user';
import { addressOwner, mailboxOf } from '../user/address-owner';
import { calendarPersonOf } from '../user/references';
import { grantAccessForReferences } from './access-grants';
import type { AwayPerson } from './away-reply';
import { sendAwayReply } from './away-reply';
import { verifyImipSender } from './imip-auth';
import type { PartHeaders } from './mail-parser';
import { parseMail, splitMime } from './mail-parser';
import type { MailExportItem, MailSearchOptions, RenamedMessage } from './mail-store';
import type { MaildirStore } from './maildir-store';
import type { EmlAttachment } from './mailfile';
import { createEmlContent } from './mailfile';
import { createUniqueMessageId } from './mailutils';
import { MAX_PERSONALISED_SEND_BYTES } from './recipients';
import { appendDraftReferences, appendReferenceLinks } from './reference-links';
import { learn } from './rspamd';
import { draftToOutboundMail } from './sender';
import { buildMailAccountChangedEvent, buildMailDeletedEvent, buildMailEvent } from './sse-events';
import { welcomeMail } from './welcome';

// Read from our own MTA's header, so it holds only for mail this server delivered.
function senderVerdict(mail: ParsedMail): { verified: boolean; reason: string } {
    const from = mail.from?.value?.[0]?.address;
    return verifyImipSender(mail.authenticationResults, getMailDomain(), from ? addressDomain(from) : null);
}

// An answer to the browser names a part and its size. The bytes come from the part's own route, because the browser's
// query cache keeps the answer, and the body already holds the images it names by Content-ID.
function blankAttachmentBytes<T extends Pick<Email, 'attachments'>>(email: T): T {
    for (const a of email.attachments) {
        a.content = Buffer.alloc(0);
        a.contentId = undefined;
    }
    return email;
}

// A draft as a save left it: the file it wrote, and what is in that file.
type SavedDraft = { draft: EmailDraft; filename: string; bytes: Buffer };

// A send nobody took: a server that refused every recipient names a typo the user can fix, anything else is ours.
function unsentError(refused: readonly string[]): ApiError {
    return refused.length
        ? new ApiError(400, `Delivery to ${refused.join(', ')} failed`)
        : new ApiError(500, 'Failed to send email');
}

// What a moved message still needs once the move is done.
type MoveFollowUp = { id: string; rescue: boolean; learnAs?: 'spam' | 'ham' };

export class Mail {
    // Upkeep that runs beside the open, awaited by destruct, so it never reads a folder a home deletion is removing.
    private upkeep: Promise<unknown> = Promise.resolve();

    public constructor(
        public readonly home: Home,
        private readonly store: MaildirStore,
    ) {}

    // False for a team on copies, whose mail nobody can open.
    public get hasMailbox(): boolean {
        return this.store.hasMailbox;
    }

    public async init(): Promise<void> {
        const ownerId = this.home.user.id;
        const isNew = await this.store.init({
            received: (emails, isNewMessage) => {
                this.broadcast(emails.map((email) => buildMailEvent(SSEventType.MAIL_RECEIVED, ownerId, email)));
                for (const email of emails) {
                    if (!isNewMessage || !email.fromShort || email.mailbox === MAILBOX_JUNK) continue;
                    this.home.notify({
                        type: 'mail',
                        title: `New mail from ${email.fromShort}`,
                        body: email.subject || '(no subject)',
                        tag: NEW_MAIL_TAG,
                        coalesce: true,
                        details: {
                            mailId: email.id,
                            snippet: email.textShort ? truncateText(email.textShort, 120) : undefined,
                        },
                    });
                }
            },
            // Only the inbox's own rows change its unread count.
            flagsChanged: (emails) => {
                this.broadcast(emails.map((email) => buildMailEvent(SSEventType.MAIL_FLAGS_CHANGED, ownerId, email)));
                if (emails.some((email) => email.mailbox === MAILBOX_INBOX)) this.readNotificationOnceInboxRead();
            },
            moved: (moved) => {
                this.broadcast(moved.map(({ email }) => buildMailEvent(SSEventType.MAIL_MOVED, ownerId, email)));
                if (moved.some(({ from }) => from === MAILBOX_INBOX)) this.readNotificationOnceInboxRead();
            },
            deleted: (messages) => {
                this.broadcast(messages.map(({ id }) => buildMailDeletedEvent(ownerId, id)));
                if (messages.some(({ mailbox }) => mailbox === MAILBOX_INBOX)) this.readNotificationOnceInboxRead();
            },
        });
        // The folder watchers start only when somebody has the home open in a tab.
        if (!this.hasMailbox) return;
        // A team's stand-in user has no email, and nobody to welcome.
        if (isNew && this.home.user.email) {
            const welcome = await welcomeMail(this.home.user.name, this.home.mailAddress);
            if (welcome) await this.store.append(MAILBOX_INBOX, welcome, parseMail(welcome));
        }
        this.upkeep = Promise.all([
            this.store.cleanupStaleTemps().catch((err) => console.error('mail: stale temp cleanup failed', err)),
            this.store.expireJunk().catch((err) => console.error('mail: Junk expiry failed', err)),
            this.store.drainHeldFolders().catch((err) => console.error('mail: finishing a folder delete failed', err)),
        ]);
    }

    // A home opened only to deliver a notification or a share needs no watchers, and on macOS each one
    // blocks the event loop for longer the more the process already holds.
    public async watchFolders(): Promise<void> {
        await this.store.watch();
    }

    public async destruct(): Promise<void> {
        await this.store.unwatch();
        await this.upkeep;
        return this.store.destruct();
    }

    private emitFlagsChanged(changed: readonly RenamedMessage[]): void {
        this.broadcast(
            changed.map(({ email }) => buildMailEvent(SSEventType.MAIL_FLAGS_CHANGED, this.home.user.id, email)),
        );
    }

    // Tells the open tabs of one batch of changes. A person's own tabs hear it at once. A team has no event stream, so
    // its change goes to the members whose Home is loaded, looked up once, and the change never waits for that.
    private broadcast(changes: readonly SSEventMail[]): void {
        if (changes.length === 0) return;
        const ownerId = this.home.user.id;
        // Patching more rows than a page keeps a tab about as busy as refetching the pages it has loaded, and each row
        // of a team's mail goes to every member online.
        const events = changes.length > MAIL_PAGE_SIZE ? [buildMailAccountChangedEvent(ownerId)] : changes;
        const owner = parseReference(ownerId);
        if (owner?.kind !== 'team') {
            for (const event of events) this.home.broadcast(event);
            return;
        }
        loadedReaders(ownerId, [owner.ref])
            .then((members) => {
                for (const event of events) broadcastToHomes(members, event);
            })
            .catch((err) => console.error(`mail: telling the members of ${ownerId} failed`, err));
    }

    private readNotificationOnceInboxRead(): void {
        if (!this.store.hasUnread(MAILBOX_INBOX)) this.home.markNotificationRead(NEW_MAIL_TAG);
    }

    public async size(): Promise<number> {
        return this.store.size();
    }

    public search(opts: MailSearchOptions): EmailSummary[] {
        if (!this.hasMailbox) return [];
        // The FTS mailbox filter matches the stored value exactly, so any caller casing is canonicalized first.
        const mailboxes = opts.mailboxes?.map(canonicalMailbox);
        return this.store.search({ ...opts, mailboxes });
    }

    // -- Mailbox operations --

    public async mailboxesList(): Promise<MaildirMailbox[]> {
        return this.store.mailboxesList();
    }

    // A change to the folders tells every tab of the account once, which refetches its folders, its lists and its open
    // message, since a rename or a delete moves every row of the folder.
    public async mailboxCreate(name: string): Promise<MaildirMailbox> {
        const mailbox = await this.store.createMailbox(name);
        this.broadcast([buildMailAccountChangedEvent(this.home.user.id)]);
        return mailbox;
    }

    // Both also tell the tabs when they fail part-way, since some folders may have moved or some mail be in Trash.
    public async mailboxRename(mailbox: string, name: string): Promise<MaildirMailbox> {
        try {
            return await this.store.renameMailbox(canonicalMailbox(mailbox), name);
        } finally {
            this.broadcast([buildMailAccountChangedEvent(this.home.user.id)]);
        }
    }

    public async mailboxDelete(mailbox: string): Promise<void> {
        try {
            await this.store.deleteMailbox(canonicalMailbox(mailbox));
        } finally {
            this.broadcast([buildMailAccountChangedEvent(this.home.user.id)]);
        }
    }

    // Without a mailbox here the address is unknown to delivery, and a 404 makes Postfix bounce rather than retry. One
    // the store has not opened yet answers 503, which makes Postfix try again.
    public async mailboxDeliver(message: Buffer, receivedAt?: Date, away?: AwayPerson): Promise<string> {
        if (!isHostedAddress(this.home.mailAddress)) throw new ApiError(404, 'This account has no mailbox here');
        let parsed: ParsedMail | undefined;
        try {
            parsed = parseMail(message);
        } catch (error) {
            console.error('mail: a delivered message does not parse, so it goes to the inbox unread for spam', error);
        }
        const spam = isSpamFilterEnabled() && parsed?.spam === true;
        const uniqueId = await this.store.append(spam ? MAILBOX_JUNK : MAILBOX_INBOX, message, parsed, {
            arrival: true,
            receivedAt,
        });
        // An invitation held in Junk waits for a rescue. Awaited, so the event exists before the app asks for it.
        if (parsed && !spam) {
            await this.actOnInvitation(parsed).catch((error) => console.error('iMIP processing failed:', error));
        }
        // Not awaited: Postfix gives up on a delivery after 30 seconds and delivers it again.
        if (away && parsed && !spam) {
            void sendAwayReply(away, parsed).catch((error) => console.error('mail: an away reply failed', error));
        }
        return uniqueId;
    }

    // No invitation runs on import: the file carries no DKIM verdict this server recorded.
    public async messageImport(bytes: Buffer): Promise<ImportMailResult> {
        // The parse is the one the store indexes. Only the split headers carry the time the last server stamped.
        let headers: PartHeaders;
        let parsed: ParsedMail;
        try {
            headers = splitMime(bytes).headers;
            parsed = parseMail(bytes);
        } catch {
            // A delivery must keep mail it can't parse, but an import has a person to tell.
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
        const id = await this.store.append(MAILBOX_INBOX, bytes, parsed, { receivedAt });
        return { id };
    }

    public async mailboxGet(
        mailbox: string,
        opts?: { limit?: number; beforeReceivedAt?: number; beforeId?: string },
    ): Promise<MailboxPage> {
        const { limit = MAIL_PAGE_SIZE, beforeReceivedAt, beforeId } = opts ?? {};
        // Half a cursor, such as a tab on an older build sends, would serve the first page over and over.
        if ((beforeReceivedAt === undefined) !== (beforeId === undefined)) {
            throw new ApiError(400, 'A page cursor needs both beforeReceivedAt and beforeId');
        }
        const before =
            beforeReceivedAt !== undefined && beforeId !== undefined
                ? { receivedAt: new Date(beforeReceivedAt), id: beforeId }
                : undefined;
        // One row past the page tells whether another page follows.
        const rows = await this.store.listMessages(canonicalMailbox(mailbox), { limit: limit + 1, before });
        const emails = rows.slice(0, limit);
        const last = emails[limit - 1];
        const nextCursor =
            rows.length > limit ? { beforeReceivedAt: last.receivedAt.getTime(), beforeId: last.id } : null;
        return { emails, nextCursor };
    }

    // -- Message operations --

    public async messageGet(messageId: string, signal?: AbortSignal): Promise<Email | null> {
        const message = await this.store.getMessage(messageId, signal);
        if (!message) return null;

        // Summarize invite parts while the parsed content is still in memory, then blank it.
        for (const a of message.attachments) {
            if (isCalendarPart(a)) {
                const invite = summarizeCalendarInvite(a, calendarPersonOf(this.home.user));
                a.calendarInvite = invite && {
                    ...invite,
                    senderUnverified: await this.isKeptOffCalendar(message, invite),
                };
            }
        }
        blankAttachmentBytes(message);

        return message;
    }

    public async messageGetFile(messageId: string): Promise<ArrayBuffer> {
        return this.store.getRawMessage(messageId);
    }

    public exportMessages(): AsyncGenerator<MailExportItem> {
        return this.store.exportMessages();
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

    // These take a batch and answer the messages whose file they could not change. A message already gone is skipped,
    // so a second tab never fails the rest.
    public async messagesDelete(messageIds: readonly string[]): Promise<BulkResult> {
        const { changed, failed } = await this.store.delete(messageIds);
        this.broadcast(changed.map(({ id }) => buildMailDeletedEvent(this.home.user.id, id)));
        this.readNotificationOnceInboxRead();
        return { failed };
    }

    public async messagesMove(messageIds: readonly string[], targetMailbox: string): Promise<BulkResult> {
        targetMailbox = canonicalMailbox(targetMailbox);
        const { changed, failed } = await this.store.move(messageIds, targetMailbox);
        this.broadcast(changed.map(({ email }) => buildMailEvent(SSEventType.MAIL_MOVED, this.home.user.id, email)));

        const followUps: MoveFollowUp[] = [];
        for (const { email, from } of changed) {
            // Into Junk from mail we received is a report, and Junk to the inbox a rescue; any other move, such as Junk
            // to Trash, may be tidying.
            const rescue = from === MAILBOX_JUNK && targetMailbox === MAILBOX_INBOX;
            const report = canReportSpam(from) && targetMailbox === MAILBOX_JUNK;
            const learnAs = !isSpamFilterEnabled() ? undefined : report ? 'spam' : rescue ? 'ham' : undefined;
            if (rescue || learnAs) followUps.push({ id: email.id, rescue, learnAs });
        }
        this.readNotificationOnceInboxRead();
        if (followUps.length > 0) {
            void this.afterMove(followUps).catch((error) =>
                console.error('mail: the steps after a move failed', error),
            );
        }
        return { failed };
    }

    // One message at a time and outside the store's lock, so a large Not spam never holds the event loop, the store or
    // rspamd. A rescue runs the invitation delivery held back, which rspamd's mark shows; a failure is only logged.
    private async afterMove(followUps: readonly MoveFollowUp[]): Promise<void> {
        for (const { id, rescue, learnAs } of followUps) {
            let bytes: ArrayBuffer;
            try {
                bytes = await this.store.getRawMessage(id);
            } catch (error) {
                console.error(`mail: reading message ${id} after its move failed`, error);
                continue;
            }
            if (rescue) {
                try {
                    const parsed = parseMail(Buffer.from(bytes));
                    if (parsed.spam) await this.actOnInvitation(parsed);
                } catch (error) {
                    console.error('iMIP processing failed:', error);
                }
            }
            if (learnAs) await learn(bytes, learnAs);
        }
    }

    private async actOnInvitation(parsed: ParsedMail): Promise<void> {
        if (!this.home.hasCalendar || !parsed.attachments.some(isCalendarPart)) return;
        await processInboundImip(this.home, parsed, senderVerdict(parsed));
    }

    // The calendar is asked too, since an event can arrive another way, such as from a member here or an import.
    private async isKeptOffCalendar(mail: ParsedMail, invite: CalendarInvite): Promise<boolean> {
        if (!this.home.hasCalendar || invite.method !== 'REQUEST' || !invite.forRecipient) return false;
        if (senderVerdict(mail).verified) return false;
        return (await this.home.calendar.getEventsByUid(invite.uid)).length === 0;
    }

    public async messagesSetFlags(
        messageIds: readonly string[],
        flags: { read?: boolean; flagged?: boolean },
    ): Promise<BulkResult> {
        const { changed, failed } = await this.store.setFlags(messageIds, {
            ...(flags.read !== undefined && { seen: flags.read }),
            ...(flags.flagged !== undefined && { flagged: flags.flagged }),
        });
        this.emitFlagsChanged(changed);
        this.readNotificationOnceInboxRead();
        return { failed };
    }

    public async messageSetReplied(messageId: string): Promise<void> {
        const { changed, failed } = await this.store.setFlags([messageId], { replied: true });
        if (failed.length > 0) throw new ApiError(500, failed[0].message);
        this.emitFlagsChanged(changed);
    }

    // -- Draft & Send --

    public async messageHandleDraft(email: NewDraft, options: DraftUpdateOptions = {}): Promise<EmailDraft> {
        const { draft } = await this.writeDraft(email, options);
        return blankAttachmentBytes(draft);
    }

    // The request is the whole draft: a field it leaves out is cleared. Only the attachments live on the server alone,
    // so it names the parts to keep. A save skips one that is gone, and its answer tells the composer. A send can't.
    private async writeDraft(email: NewDraft, options: DraftUpdateOptions, sending = false): Promise<SavedDraft> {
        const address = await this.draftFrom(email, sending);
        // A blank id counts as none, or the file would carry a `Message-ID: <@domain>`. Folded to NFC, so one spelling
        // reaches the filesystem.
        const existingId = email.id?.trim().normalize('NFC') || undefined;
        if (existingId && !isSafePathSegment(existingId)) throw new ApiError(400, `Invalid draft id: ${existingId}`);

        const attachments: EmlAttachment[] = [];
        const keep = options.keepAttachments && [...options.keepAttachments];
        // No row means an IMAP client replaced this draft under another id. This save writes the old id again, and the
        // user sees two drafts with neither lost.
        if (existingId && this.store.getSummary(existingId)) {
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
        if (sending && keep?.length) {
            const names = keep.map((k) => k.filename).join(', ');
            throw new ApiError(
                412,
                `Nothing was sent: this draft no longer has ${names}. Attach what is missing, or press Send to go without.`,
            );
        }
        for (const tempId of options.tempAttachmentIds ?? []) {
            const temp = await this.store.readDraftTempFile(tempId);
            if (!temp) throw new ApiError(404, `Temp attachment '${tempId}' not found`);
            attachments.push({ filename: temp.filename, content: temp.content, contentType: temp.contentType });
        }

        const newId = existingId ?? createUniqueMessageId();
        const cleanHtml = email.html ?? '';
        const driveReferences = email.driveReferences ?? [];
        const bytes = await createEmlContent({
            id: newId,
            subject: email.subject ?? '',
            from: { value: [{ address, name: this.home.user.name }], text: address },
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

        // Persist under the id baked into the EML header: a minted id leaves the wire Message-ID out of sync with the
        // Sent EML.
        const { email: draft, filename } = await this.store.saveDraft(bytes, newId);
        // saveDraft always writes the D flag. The guard carries that rule into the type.
        if (!isEmailDraft(draft)) throw new Error(`Draft '${draft.id}' was saved without the draft flag`);

        for (const tempId of options.tempAttachmentIds ?? []) {
            await this.store.cleanupDraftTemp(tempId);
        }

        // A sync may drop the row of a draft an IMAP client replaced since, and then there is nothing to show.
        const row = this.store.getSummary(draft.id);
        if (row) this.broadcast([buildMailEvent(SSEventType.MAIL_DRAFT_UPDATED, this.home.user.id, row)]);

        // What the composer sent, not the file's copy of it: the file's holds the pills, which a send draws afresh.
        draft.html = cleanHtml;
        draft.text = email.text ?? '';
        draft.driveReferences = driveReferences;
        return { draft, filename, bytes };
    }

    // The mailbox sends from any address whose mail lands in it, the rule Postfix holds a mail app to. A save keeps any
    // other address too, so a draft whose alias was removed still shows who it was to come from.
    private async draftFrom(email: NewDraft, sending: boolean): Promise<string> {
        const wanted = email.from?.value[0]?.address;
        if (!wanted) return this.home.mailAddress;
        const from = wireAddress(wanted);
        if (!sending || from === this.home.mailAddress) return from;
        if (mailboxOf(await addressOwner(from))?.ownerId === this.home.user.id) return from;
        throw new ApiError(403, `You can't write from ${wanted}. Pick another address in From.`);
    }

    public async uploadDraftAttachment(request: Request, maxSize: number): Promise<DraftAttachmentUpload> {
        try {
            const events = parseMultipartRequest(request, { maxFileSize: maxSize });
            for await (const event of events) {
                if (event.type !== 'part' || !event.filename) continue;
                return await this.store.persistDraftTemp(
                    async (writer) => {
                        // Advances the same generator: drains this part's body, then stops at its end.
                        let size = 0;
                        for await (const next of events) {
                            if (next.type === 'end') break;
                            if (next.type === 'chunk') {
                                writer.write(next.data);
                                size += next.data.byteLength;
                            }
                        }
                        return size;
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

    // The user is who shares the linked files. The mail itself goes out from the mailbox.
    public async messageSend(
        mailToSend: NewDraft,
        user: User,
        options: SendDraftOptions = {},
    ): Promise<SentMailResult> {
        // The save hands back the parts' bytes for SMTP, and a From this mailbox may send from.
        const saved = await this.writeDraft(mailToSend, { keepAttachments: options.keepAttachments }, true);
        const mail = saved.draft;
        const message = draftToOutboundMail(mail, this.home.mailAddress);
        const allRecipients = [...message.to, ...(message.cc ?? []), ...(message.bcc ?? [])];

        // Pre-bake bodies: a guest's copy personalizes its links off this base, the members' copy bakes bare ones.
        const refs = mail.driveReferences ?? [];
        const baseHtml = message.html || '';
        const baseText = message.text;

        // Links count as content, so a ref-only send is legitimate and only an empty subject, body and ref list is
        // refused.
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
        if (options.grantAccessRefIds?.length) {
            await grantAccessForReferences(
                user,
                refs,
                options.grantAccessRefIds,
                [...message.to, ...(message.cc ?? [])].map((a) => a.address),
            );
        }

        const guests = allRecipients.filter((r) => !isMemberDomainAddress(r.address));
        const failedRecipients: string[] = [];

        // Personalizing re-sends every attachment per guest, so an unbounded fan-out stalls the MTA and the browser.
        const fanOutBytes =
            guests.length * (message.attachments ?? []).reduce((sum, a) => sum + Buffer.byteLength(a.content), 0);

        if (!refs.length || !guests.length || fanOutBytes > MAX_PERSONALISED_SEND_BYTES) {
            // One send with bare links, no per-recipient envelope.
            message.html = appendReferenceLinks(baseHtml, refs);
            message.text = baseText + renderAttachmentLinksText(refs);
            const { sent, refused } = await trySendMail(message);
            if (!sent) throw unsentError(refused);
            failedRecipients.push(...refused);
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

            let anySent = false;
            let anyUnreached = false;
            for (const copy of copies) {
                const { sent, refused } = await trySendMail(copy);
                anySent ||= sent;
                anyUnreached ||= !sent && !refused.length;
                failedRecipients.push(...(sent ? refused : copy.envelope.to));
            }
            if (!anySent) throw unsentError(anyUnreached ? [] : failedRecipients);
        }

        // From here the mail is out, and an error would make the user send it twice. So a failure to file it in Sent or
        // to mark the message it answers is only logged.
        await this.fileSent(saved).catch((err) => console.error('mail: filing a sent message in Sent failed', err));
        if (mail.repliedToId) {
            await this.messageSetReplied(mail.repliedToId).catch((err) =>
                console.error('mail: marking the answered message failed', err),
            );
        }

        blankAttachmentBytes(mail);
        return failedRecipients.length ? { ...mail, failedRecipients } : mail;
    }

    // A draft that a colleague saved again or deleted while the mail was on its way is theirs to keep or lose, so what
    // went out becomes a message of its own in Sent.
    private async fileSent({ draft, filename, bytes }: SavedDraft): Promise<void> {
        const { changed, failed } = await this.store.moveToSent(draft.id, filename);
        for (const { email } of changed) {
            this.broadcast([
                buildMailEvent(SSEventType.MAIL_MOVED, this.home.user.id, email),
                buildMailEvent(SSEventType.MAIL_SENT, this.home.user.id, email),
            ]);
        }
        if (changed.length + failed.length > 0) return;
        await this.store.append(MAILBOX_SENT, bytes, parseMail(bytes), { isRead: true });
    }
}
