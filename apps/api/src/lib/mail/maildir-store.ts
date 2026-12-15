// MaildirStore keeps a Home's mail as plain files in the Maildir layout, the same folders the IMAP
// server reads, so Eigen and other mail apps always see the same mail. Next to the files it keeps an
// index database for fast lists and search. The mail part of a Home reads, writes and moves
// messages and drafts through it. A Home with no mailbox here opens neither, and only counts what it kept.

import type { FSWatcher } from 'node:fs';
import * as path from 'node:path';
import { JUNK_MAX_AGE_DAYS } from '@workspace/lib/constants/mail';
import {
    isStandardMailbox,
    MAILBOX_DRAFTS,
    MAILBOX_INBOX,
    MAILBOX_JUNK,
    MAILBOX_SENT,
    mailboxListFlags,
    STANDARD_MAILBOXES,
} from '@workspace/lib/constants/mailboxes';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type {
    Attachment,
    DraftAttachmentUpload,
    Email,
    EmailSummary,
    MaildirMailbox,
    ParsedMail,
} from '@workspace/lib/types/mail';
import { mailAttachmentName } from '@workspace/lib/types/mail';
import type { BunFile, FileSink } from 'bun';
import { Semaphore } from '../../utils/semaphore';
import { PATHS } from '../config/paths';
import { isHostedAddress } from '../config/server-config';
import { ApiError, inChunks, isEnoent, isSafePathSegment, LocalFilesystem } from '../core';
import type { Home } from '../home';
import { indexedEmailOf, parseEml, parseEmlBytes, parseEmlForReader } from './mail-parse';
import type {
    MailExportItem,
    MailExportMessage,
    MailFlag,
    MailSearchOptions,
    MailStoreEvents,
    RenamedMessage,
} from './mail-store';
import type { EmailFileRow } from './maildb';
import { MailDB, RECEIVED_AT_MISSING, readMailIndexSize } from './maildb';
import {
    buildMaildirFilename,
    createUniqueMessageId,
    emailFlagsOf,
    filenameWithFlags,
    getMailIDfromFileName,
    maildirFolder,
} from './mailutils';

// The Maildir spec's own age: a `tmp/` file older than this is a crash leftover, never an in-flight write.
const STALE_MAILDIR_TEMP_MAX_AGE_MS = 36 * 60 * 60 * 1000;
// Every burst of mail SSE events re-lists the mailboxes, so a listing syncs an unwatched folder at most this often.
const BACKGROUND_RECONCILE_INTERVAL_MS = 60 * 1000;
// Sibling of the Maildir tree (not inside it) so Dovecot IMAP doesn't see it as a folder.
const DRAFT_ATTACHMENTS_DIR = 'draft-attachments';
// A file uploaded for a draft is folded into the draft at its next save: one older than this was abandoned.
const DRAFT_ATTACHMENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const JUNK_MAX_AGE_MS = JUNK_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
// Messages a batch or a sync changes in one go, with a turn of the event loop between: one transaction per message
// dominates a cold index, and a change of thousands in one piece would hold the loop.
const INDEX_CHUNK = 250;

// Staged attachments are charged to the mail quota, and both surfaces that report it walk them here.
function readDraftStagingSize(homeFs: LocalFilesystem): Promise<number> {
    return homeFs.dirSize(path.join(PATHS.MAIL.ROOT, DRAFT_ATTACHMENTS_DIR));
}

// The admin usage view reads this for a Home nobody booted, so it must count exactly what `MaildirStore.size()` counts.
export async function readMailTotalSize(homeFs: LocalFilesystem): Promise<number> {
    return readMailIndexSize(homeFs.absolutePath(PATHS.MAIL.DB)) + (await readDraftStagingSize(homeFs));
}

// Dovecot spells non-ASCII folder names in modified UTF-7 (`Ärger` is `.&AMQ-rger`), so the rule bans path breakage,
// not characters.
const MAILBOX_SEGMENT_MAX_LENGTH = 200;
const CONTROL_CHARACTER = /\p{Cc}/u;

function isValidMailboxPath(mailbox: string): boolean {
    return mailbox
        .split(/[./]/)
        .every(
            (segment) =>
                segment.length > 0 &&
                segment.length <= MAILBOX_SEGMENT_MAX_LENGTH &&
                !CONTROL_CHARACTER.test(segment) &&
                segment.trim() === segment,
        );
}

// Folded to NFC, the rule `isSafePathSegment` assumes, so an accented id names one file and not two. Refused, never
// mapped onto a safe name: two mapped ids would collide on one file.
function safeFileId(id: string): string {
    const name = id.normalize('NFC');
    if (!isSafePathSegment(name)) throw new ApiError(400, `Invalid mail id: ${id}`);
    return name;
}

// A file or folder another program deleted or renamed meanwhile, which a walk over the Maildir passes by.
async function unlessGone<T>(read: Promise<T>): Promise<T | null> {
    try {
        return await read;
    } catch (e: unknown) {
        if (isEnoent(e)) return null;
        throw e;
    }
}

// What a batch changed, and the messages whose file it could not change.
type FileChanges<Row> = { changed: Row[]; failed: BulkResult['failed'] };

// The reason a person sees says nothing of the error, which names the server's paths, so that is only logged.
const CHANGE_FAILED = "The message's file could not be changed";

function fileFailure(id: string, error: unknown): BulkResult['failed'][number] {
    console.error(`maildir: changing the file of message ${id} failed`, error);
    return { id, message: CHANGE_FAILED };
}

export class MaildirStore {
    private readonly basePath = PATHS.MAIL.MAILDIR;
    public readonly storage: LocalFilesystem;
    private readonly db: MailDB;
    private events!: MailStoreEvents;
    private readonly reconcilingMailboxes = new Map<string, Promise<void>>();
    // What the next pass of a mailbox's sync must look at: the files its watchers named, or null for the whole folder.
    // A request that joins a running sync lands here, since its change may come after that pass read the folder.
    private readonly pendingSyncs = new Map<string, Set<string> | null>();
    private readonly lastReconcileStartedAt = new Map<string, number>();
    // A sync must not straddle a mutation's file-and-row pair: its delete phase would drop just-moved rows, and a
    // watcher's check would find a file without its row.
    private readonly storeLock = new Semaphore(1);
    // Keyed by watched directory, so a list can tell whether its folder still has both watchers.
    private readonly watchers = new Map<string, FSWatcher>();
    // size() answers from memory: the quota gate calls it on every metered write, and a walk per call makes an N-card
    // sync O(N²).
    private indexBytes = 0;
    private stagedBytes = 0;
    // Decided once, by init: an address the Home gets after that waits for its next open.
    private opened = false;

    public constructor(private readonly home: Home) {
        this.storage = new LocalFilesystem(`${home.homeDir}/${PATHS.MAIL.ROOT}`);
        this.db = new MailDB(home);
    }

    // Whether this Home keeps a mailbox here, so whether its Maildir and index are open.
    public get hasMailbox(): boolean {
        return this.opened;
    }

    // -- Lifecycle --

    // True when a fresh, empty store was created.
    public async init(events: MailStoreEvents): Promise<boolean> {
        this.events = events;
        // Without a mailbox here, such as with mail off or a team on copies, the store builds no Maildir and opens no
        // index, yet the mail kept on disk still counts.
        if (!isHostedAddress(this.home.mailAddress)) {
            this.indexBytes = readMailIndexSize(this.home.fs.absolutePath(PATHS.MAIL.DB));
            await this.recountStaged();
            return false;
        }
        const isNew = !(await this.storage.dirExists(this.basePath));
        // Dovecot makes a folder only once a mail app uses it, at times without its cur/, and a mail app can delete one.
        for (const mailbox of STANDARD_MAILBOXES) {
            if (!(await this.storage.dirExists(this.curOf(mailbox)))) await this.createMailboxDir(mailbox);
        }
        await this.db.init();
        this.opened = true;
        // Seeded once from the index and the staging dir; every row and staged file adjusts it thereafter.
        this.indexBytes = this.db.size();
        await this.recountStaged();
        return isNew;
    }

    public async destruct(): Promise<void> {
        // Behind a write that has its file on disk already: without its row it would answer an error, and the retry
        // would store the message twice.
        await this.storeLock.run(() => this.db.destruct());
    }

    public async unwatch(): Promise<void> {
        for (const watcher of this.watchers.values()) watcher.close();
        this.watchers.clear();
        // A sync still in flight would reach the db the domain closes next.
        await Promise.allSettled([...this.reconcilingMailboxes.values()]);
    }

    // Watches the standard six, so a change an IMAP client makes reaches the index, and the user, at once.
    // A folder that gets its watcher only now is reconciled once, for what changed while nobody watched it.
    public async watch(): Promise<void> {
        if (!this.opened) return;
        for (const mailbox of STANDARD_MAILBOXES) {
            if (!(await this.watchMailbox(mailbox))) continue;
            this.reconcileMailbox(mailbox).catch((err) => console.error('maildir: mailbox sync failed', err));
        }
    }

    // True when it attached a watcher: a subdir missing last time is retried, and only the caller that attached
    // reconciles.
    private async watchMailbox(mailbox: string): Promise<boolean> {
        let attached = false;
        for (const subdir of [PATHS.MAIL.CUR, PATHS.MAIL.NEW]) {
            const dir = path.join(this.mailboxDir(mailbox), subdir);
            if (this.watchers.has(dir)) continue;
            // Read before the watch attaches, so a dir replaced in between costs a spare re-attach, never a dead
            // watcher.
            const identity = await this.dirIdentity(dir);
            // A listing still in flight during teardown would re-attach what unwatch() just closed.
            if (identity === null || this.home.closing || this.watchers.has(dir)) continue;
            try {
                const watcher = this.storage.watch(dir, (_event, name) => {
                    const changed = name === null ? undefined : path.join(subdir, name);
                    this.reconcileMailbox(mailbox, changed).catch((err) =>
                        console.error('maildir: mailbox sync failed', err),
                    );
                    // inotify leaves a removed dir's handle dead without an error, and a dir recreated since is another
                    // dir.
                    this.dirIdentity(dir)
                        .then(async (current) => {
                            if (current === identity || this.watchers.get(dir) !== watcher) return;
                            this.dropWatcher(dir, watcher);
                            if (current === null) return;
                            await this.watchMailbox(mailbox);
                            await this.reconcileMailbox(mailbox);
                        })
                        .catch((err) => console.error('maildir: watcher check failed', err));
                });
                watcher.on('error', () => this.dropWatcher(dir, watcher));
                this.watchers.set(dir, watcher);
                attached = true;
            } catch {
                // Removed between the stat and the watch
            }
        }
        return attached;
    }

    private isWatched(mailbox: string): boolean {
        const dir = this.mailboxDir(mailbox);
        return this.watchers.has(path.join(dir, PATHS.MAIL.CUR)) && this.watchers.has(path.join(dir, PATHS.MAIL.NEW));
    }

    private dropWatcher(dir: string, watcher: FSWatcher): void {
        watcher.close();
        if (this.watchers.get(dir) === watcher) this.watchers.delete(dir);
    }

    // Linux hands a removed dir's inode number to the next dir created, so the birth time tells the two apart.
    private dirIdentity(dir: string): Promise<string | null> {
        return this.storage.stat(dir).then(
            (stats) => `${stats.ino}:${stats.birthtimeMs}`,
            () => null,
        );
    }

    public async size(): Promise<number> {
        return this.indexBytes + this.stagedBytes;
    }

    // The staging dir holds one compose session at most, so a re-walk is free and, unlike a running delta, cannot
    // drift.
    private async recountStaged(): Promise<void> {
        this.stagedBytes = await readDraftStagingSize(this.home.fs);
    }

    public search(opts: MailSearchOptions): EmailSummary[] {
        return this.db.searchMail(opts);
    }

    // -- Mailbox operations --

    public async mailboxesList(): Promise<MaildirMailbox[]> {
        // Also gives a standard folder that was recreated since its watcher back.
        await this.watch();
        const paths = await this.listMailboxPaths();
        // A folder only the index still names was deleted, and its sync drops its rows. It comes after those on disk,
        // so a folder an IMAP client renamed takes its rows along first.
        for (const name of new Set([...paths, ...this.db.indexedMailboxes()])) {
            const lastSync = this.lastReconcileStartedAt.get(name) ?? 0;
            if (this.isWatched(name) || Date.now() - lastSync < BACKGROUND_RECONCILE_INTERVAL_MS) continue;
            this.reconcileMailbox(name).catch((err) => console.error('maildir: background mailbox sync failed', err));
        }
        return paths.map((name) => this.getMailboxInfo(name, paths));
    }

    public async listMessages(
        mailbox: string,
        opts: { limit: number; before?: { receivedAt: Date; id: string } },
    ): Promise<EmailSummary[]> {
        if (!(await this.mailboxExists(mailbox))) {
            throw new ApiError(404, `Mailbox '${mailbox}' not found`);
        }
        // An open with no rows, or a row without a received time, waits for its sync; otherwise the index answers at
        // once and the sync's events carry what changed. A watched folder and a later page start no sync.
        if (!this.db.hasEmails({ mailbox }) || this.db.hasRowsWithoutReceivedAt(mailbox)) {
            await this.reconcileMailbox(mailbox);
        } else if (!opts.before && !this.isWatched(mailbox)) {
            this.reconcileMailbox(mailbox).catch((err) =>
                console.error('maildir: background mailbox sync failed', err),
            );
        }
        return this.db.listMessages(mailbox, opts);
    }

    // -- Message operations --

    public getSummary(messageId: string): EmailSummary | undefined {
        return this.db.getSummaries([messageId]).at(0);
    }

    public hasUnread(mailbox: string): boolean {
        return this.db.hasEmails({ mailbox, unread: true });
    }

    // null means the message is gone: a parse, read or DB fault propagates rather than masking as a missing message.
    public async getMessage(messageId: string, signal?: AbortSignal): Promise<Email | null> {
        const message = await this.readMessage(messageId);
        if (!message) return null;

        const { filename: _filename, ...summary } = message.row;
        const parsed = await parseEmlForReader(
            messageId,
            summary.mailbox,
            Buffer.from(message.bytes),
            summary.isDraft,
            signal,
        );
        return { ...parsed, ...summary };
    }

    public async getRawMessage(messageId: string): Promise<ArrayBuffer> {
        const message = await this.readMessage(messageId);
        if (!message) throw new ApiError(404, `Message '${messageId}' not found`);
        return message.bytes;
    }

    public async getAttachments(messageId: string): Promise<Attachment[]> {
        const message = await this.readMessage(messageId);
        if (!message) throw new ApiError(404, `Message '${messageId}' not found`);
        return parseEmlBytes(messageId, message.row.mailbox, Buffer.from(message.bytes)).attachments;
    }

    // Another program renames a file before a sync looks, and a batch of ours before it writes the rows. So a file not
    // where its row says is looked up by its id, and the row answered is the one the name found would give.
    private async readMessage(messageId: string): Promise<{ row: EmailFileRow; bytes: ArrayBuffer } | null> {
        const row = this.db.getFileRows([messageId]).at(0);
        if (!row) return null;
        try {
            return { row, bytes: await this.getMessageFile(row.mailbox, row.filename).arrayBuffer() };
        } catch (e: unknown) {
            if (!isEnoent(e)) throw e;
        }
        for (const mailbox of new Set([row.mailbox, ...(await this.listMailboxPaths())])) {
            // An unread message an IMAP client moved waits in new/ for the next sync of its folder.
            for (const subdir of [PATHS.MAIL.CUR, PATHS.MAIL.NEW]) {
                const filename = (await this.namesById(mailbox, subdir)).get(messageId);
                if (!filename) continue;
                const bytes = await this.getMessageFile(mailbox, filename, subdir).arrayBuffer();
                return { row: { ...row, mailbox, filename, ...emailFlagsOf(filename) }, bytes };
            }
        }
        return null;
    }

    // Every folder directory, those Eigen can't address included: the root, which is the inbox, the other standard
    // ones, then the rest in code-unit order, so a parent comes before its children. An open mailbox has its Maildir,
    // so the root's listing needs no unlessGone.
    public async exportFolders(): Promise<string[]> {
        const dirs: string[] = [];
        for (const entry of await this.storage.readdir(this.basePath, { withFileTypes: true })) {
            if (entry.isDirectory() && entry.name.startsWith('.')) dirs.push(entry.name);
        }
        const root = maildirFolder('', MAILBOX_INBOX);
        const standard = STANDARD_MAILBOXES.map((mailbox) => maildirFolder('', mailbox)).filter(
            (dir) => dir === root || dirs.includes(dir),
        );
        return [...standard, ...dirs.filter((dir) => !standard.includes(dir)).sort()];
    }

    // Each folder and then its messages, read from disk rather than the index, so a message that doesn't parse or waits
    // in new/ goes in too. It moves nothing and takes no lock, so a long download blocks no change.
    public async *exportMessages(dirs: readonly string[]): AsyncGenerator<MailExportItem> {
        for (const dir of dirs) {
            const folder = path.join(this.basePath, dir);
            const stat = await unlessGone(this.storage.stat(folder));
            if (!stat) continue;
            yield { dir, modified: stat.mtime };
            // A rename keeps a file's inode and id, so a message Dovecot moved to cur/ or a flag change renamed goes in
            // once, while a hard-linked copy or a reused inode has another id. One gone by its read is looked for again
            // under its new name when the folder is done.
            const sent = new Set<string>();
            let missed = false;
            const message = (file: string) =>
                this.exportMessage(dir, file, sent, () => {
                    missed = true;
                });
            for await (const file of this.messageFiles(folder)) yield message(file);
            if (missed) for await (const file of this.messageFiles(folder)) yield message(file);
        }
    }

    // The bytes are read only when asked for, so whoever walks can check its access between two messages.
    private exportMessage(dir: string, file: string, sent: Set<string>, gone: () => void): MailExportMessage {
        const id = getMailIDfromFileName(path.basename(file));
        return {
            dir,
            id,
            read: async () => {
                const stat = await unlessGone(this.storage.stat(file));
                const key = stat && `${stat.ino}:${id}`;
                if (key && sent.has(key)) return null;
                const bytes = stat && (await unlessGone(this.storage.file(file).bytes()));
                if (!key || !stat || !bytes) {
                    gone();
                    return null;
                }
                sent.add(key);
                return { modified: stat.mtime, bytes };
            },
        };
    }

    // Files any message but a draft into cur/ with its row, as a draft save does; bytes with no parse get no row and
    // stay for IMAP clients, as a sync leaves them. Only an arrival announces new mail; receivedAt backdates the file.
    public async append(
        mailbox: string,
        message: Buffer,
        parsed: ParsedMail | undefined,
        opts?: { arrival?: boolean; receivedAt?: Date; isRead?: boolean },
    ): Promise<string> {
        if (!this.opened) throw new ApiError(503, 'This mailbox is not open yet. Try again in a moment.');
        const uniqueId = createUniqueMessageId();
        const filename = buildMaildirFilename(uniqueId, { seen: opts?.isRead }, message.byteLength);
        const receivedAt = opts?.receivedAt ?? new Date();
        const row = parsed && {
            ...indexedEmailOf(uniqueId, mailbox, parsed, message.byteLength),
            receivedAt,
            filename,
            ...emailFlagsOf(filename),
        };
        await this.storeLock.run(async () => {
            this.home.refuseIfClosing();
            await this.deliver(mailbox, filename, message, receivedAt);
            if (!row) return;
            this.db.insertEmails([row]);
            this.indexBytes += row.size;
            this.events.received(this.db.getSummaries([uniqueId]), opts?.arrival ?? false);
        });
        return uniqueId;
    }

    public async saveDraft(bytes: Buffer, messageId: string): Promise<{ email: Email; filename: string }> {
        // Parsed off the lock: these bytes are exactly what parseEml would read back from the delivered file.
        const parsed = parseEmlBytes(messageId, MAILBOX_DRAFTS, bytes);

        // The file write and the row stay one step, or a watcher sync ingests the draft first and fires a spurious
        // received.
        return this.storeLock.run(async () => {
            const replaced = this.db.getFileRows([messageId]).at(0);
            // A stale tab or a replayed send names a message that has left Drafts: saving it would take it out of Sent.
            if (replaced && !replaced.isDraft) throw new ApiError(409, 'This message is no longer a draft');

            // Dovecot keys a UID on the name before the `:`, so the stamp makes every save a new message to IMAP, even
            // one that keeps the byte size.
            const filename = buildMaildirFilename(
                `${messageId},M=${crypto.randomUUID()}`,
                { draft: true, seen: true },
                bytes.byteLength,
            );
            // The save's own clock: a stat after the rename fails once a client renames the file first.
            const receivedAt = new Date();
            await this.deliver(MAILBOX_DRAFTS, filename, bytes, receivedAt);

            const email: Email = { ...parsed, receivedAt, ...emailFlagsOf(filename) };
            this.db.insertEmails([{ ...email, filename }]);
            this.indexBytes += email.size - (replaced?.size ?? 0);
            // The old file goes last, so a crash leaves the draft twice and never not at all. A sync keeps the newer.
            if (replaced) {
                await this.storage.unlinkDurable(path.join(this.curOf(replaced.mailbox), replaced.filename));
            }
            return { email, filename };
        });
    }

    // Moves a draft that went out to Sent, unless its file is no longer the one saved for the send. The draft flag goes
    // in the same rename, so a save queued on the lock never finds a sent message that is still a draft.
    public async moveToSent(messageId: string, savedAs: string): Promise<FileChanges<RenamedMessage>> {
        const [stem] = savedAs.split(':');
        return this.storeLock.run(() =>
            this.renameFiles([messageId], (_email, filename) =>
                filename.split(':')[0] === stem
                    ? { mailbox: MAILBOX_SENT, filename: filenameWithFlags(filename, { draft: false }) }
                    : undefined,
            ),
        );
    }

    public async delete(messageIds: readonly string[]): Promise<FileChanges<EmailSummary>> {
        return this.storeLock.run(() =>
            this.changeFiles(
                messageIds,
                async (email, filename) => {
                    const cur = this.curOf(email.mailbox);
                    await this.storage.unlink(path.join(cur, filename));
                    return { folders: [cur], row: email };
                },
                (deleted) => this.dropRows(deleted),
            ),
        );
    }

    // A message already in the target stays where it is.
    public async move(messageIds: readonly string[], targetMailbox: string): Promise<FileChanges<RenamedMessage>> {
        return this.storeLock.run(async () => {
            if (!(await this.mailboxExists(targetMailbox))) {
                throw new ApiError(404, `Target mailbox '${targetMailbox}' not found`);
            }
            return this.renameFiles(messageIds, (email, filename) =>
                email.mailbox === targetMailbox ? undefined : { mailbox: targetMailbox, filename },
            );
        });
    }

    public async setFlags(
        messageIds: readonly string[],
        flags: Partial<Record<MailFlag, boolean>>,
    ): Promise<FileChanges<RenamedMessage>> {
        return this.storeLock.run(() =>
            this.renameFiles(messageIds, (email, onDisk, indexed) => {
                const filename = filenameWithFlags(onDisk, flags);
                return filename === indexed ? undefined : { mailbox: email.mailbox, filename };
            }),
        );
    }

    // Renames each message's file to where `destination` says, or skips it when that says nothing. A file an IMAP
    // client already renamed to the target is renamed onto itself, so its stale row is still written.
    private async renameFiles(
        messageIds: readonly string[],
        destination: (
            email: EmailSummary,
            filename: string,
            indexed: string,
        ) => { mailbox: string; filename: string } | undefined,
    ): Promise<FileChanges<RenamedMessage>> {
        const { changed, failed } = await this.changeFiles(
            messageIds,
            async (email, filename, indexed) => {
                const to = destination(email, filename, indexed);
                if (!to) return undefined;
                const from = this.curOf(email.mailbox);
                const target = this.curOf(to.mailbox);
                await this.storage.rename(path.join(from, filename), path.join(target, to.filename));
                const renamed = { ...email, mailbox: to.mailbox, ...emailFlagsOf(to.filename) };
                // The destination is fsynced before the folder the file left, or a crash could lose it from both.
                return { folders: [target, from], row: { email: renamed, filename: to.filename, from: email.mailbox } };
            },
            (renamed) => this.db.updateFiles(renamed.map(({ email, filename }) => ({ ...email, filename }))),
        );
        return { changed: changed.map(({ email, from }) => ({ email, from })), failed };
    }

    // The caller holds the lock. Each chunk fsyncs its folders before it writes their rows, so at every yield the rows
    // name the files on disk. `change` gets the file's name as found and as the index has it.
    private async changeFiles<Row>(
        messageIds: readonly string[],
        change: (
            email: EmailSummary,
            filename: string,
            indexed: string,
        ) => Promise<{ folders: string[]; row: Row } | undefined>,
        index: (rows: Row[]) => void,
    ): Promise<FileChanges<Row>> {
        const changes: FileChanges<Row> = { changed: [], failed: [] };
        // A folder's names by id, read once per batch and only when a file is not where its row says.
        const onDisk = new Map<string, Map<string, string>>();
        const nameOnDisk = async (email: EmailSummary) => {
            const cur = this.curOf(email.mailbox);
            let names = onDisk.get(cur);
            if (!names) {
                names = await this.namesById(email.mailbox);
                onDisk.set(cur, names);
            }
            return names.get(email.id);
        };
        const files = this.db.getFileRows(messageIds);
        let started = 0;
        for await (const chunk of inChunks(files, INDEX_CHUNK)) {
            started += chunk.length;
            const folders = new Set<string>();
            const rows: Row[] = [];
            const changed: EmailSummary[] = [];
            const gone: EmailSummary[] = [];
            for (const { filename: indexed, ...email } of chunk) {
                let result: { folders: string[]; row: Row } | undefined;
                try {
                    try {
                        result = await change(email, indexed, indexed);
                    } catch (e: unknown) {
                        if (!isEnoent(e)) throw e;
                        const filename = await nameOnDisk(email);
                        if (filename === undefined) {
                            gone.push(email);
                            continue;
                        }
                        result = await change(email, filename, indexed);
                    }
                } catch (e: unknown) {
                    changes.failed.push(fileFailure(email.id, e));
                    continue;
                }
                if (!result) continue;
                for (const folder of result.folders) folders.add(folder);
                changed.push(email);
                rows.push(result.row);
            }
            // The chunks before still count. This one and those not started fail, and the next sync repairs the rows.
            try {
                for (const folder of folders) await this.storage.syncDir(folder);
                index(rows);
                this.dropRows(gone);
            } catch (e: unknown) {
                console.error('maildir: writing the index rows of a batch failed', e);
                for (const { id } of [...changed, ...gone, ...files.slice(started)])
                    changes.failed.push({ id, message: CHANGE_FAILED });
                break;
            }
            changes.changed.push(...rows);
            this.events.deleted(gone);
        }
        return changes;
    }

    private dropRows(rows: readonly Pick<EmailSummary, 'id' | 'size'>[]): void {
        this.db.deleteEmails(rows.map((row) => row.id));
        this.indexBytes -= rows.reduce((sum, row) => sum + row.size, 0);
    }

    // -- Sync --

    // A watcher names the file that changed, and a pass that has only names diffs the folder only when one of them
    // disagrees with the index. Eigen's own writes never do, so only another program's change costs a whole pass.
    private async reconcileMailbox(mailbox: string, changed?: string): Promise<void> {
        // A watcher's fire-and-forget sync started during teardown would query a closed db.
        if (this.home.closing) return;
        this.lastReconcileStartedAt.set(mailbox, Date.now());
        const pending = this.pendingSyncs.get(mailbox);
        if (changed === undefined || pending === null) this.pendingSyncs.set(mailbox, null);
        else if (pending) pending.add(changed);
        else this.pendingSyncs.set(mailbox, new Set([changed]));
        const running = this.reconcilingMailboxes.get(mailbox);
        if (running) return running;

        // Taken inside the lock, so a caller that joins a pass still waiting for the lock costs no extra one.
        const promise = (async () => {
            try {
                do {
                    await this.storeLock.run(async () => {
                        const names = this.pendingSyncs.get(mailbox);
                        this.pendingSyncs.delete(mailbox);
                        if (names && (await this.indexAgrees(mailbox, names))) return;
                        await this.doReconcileMailbox(mailbox);
                    });
                } while (this.pendingSyncs.has(mailbox) && !this.home.closing);
            } finally {
                // In the same turn as the last check, so nobody joins a loop that already ended.
                this.reconcilingMailboxes.delete(mailbox);
            }
        })();
        this.reconcilingMailboxes.set(mailbox, promise);
        return promise;
    }

    // A file in cur/ agrees when its row is here under exactly its name, which carries the flags, and a file gone when
    // no row here names it. A file in new/ is indexed by no row, so only one already moved on agrees.
    private async indexAgrees(mailbox: string, changed: ReadonlySet<string>): Promise<boolean> {
        if (changed.size > INDEX_CHUNK) return false;
        const dir = this.mailboxDir(mailbox);
        const ids = [...changed].map((name) => getMailIDfromFileName(path.basename(name)));
        const rows = new Map(this.db.getFileRows(ids).map((row) => [row.id, row]));
        for (const name of changed) {
            const file = path.basename(name);
            if (file.startsWith('.')) continue;
            let onDisk = true;
            try {
                await this.storage.stat(path.join(dir, name));
            } catch (e: unknown) {
                // Only a file known gone can agree: an error such as EACCES leaves the answer to the whole pass.
                if (!isEnoent(e)) return false;
                onDisk = false;
            }
            const row = rows.get(getMailIDfromFileName(file));
            const indexed = path.dirname(name) === PATHS.MAIL.CUR && row?.mailbox === mailbox && row.filename === file;
            if (onDisk !== indexed) return false;
        }
        return true;
    }

    private async doReconcileMailbox(mailbox: string): Promise<void> {
        await this.moveNewToCur(mailbox);

        const diskFiles = new Map<string, string>();
        for (const fileName of await this.namesIn(mailbox)) {
            if (fileName.startsWith('.')) continue;
            const id = getMailIDfromFileName(fileName);
            const sameId = diskFiles.get(id);
            diskFiles.set(
                id,
                sameId && mailbox === MAILBOX_DRAFTS ? await this.keepNewerDraftFile(sameId, fileName) : fileName,
            );
        }

        const dbRecords = this.db.listReconcileRows(mailbox);
        const dbById = new Map(dbRecords.map((r) => [r.id, r]));

        // The events wait on each chunk's commit, and carry the rows as the list reads them back.
        const newEntries = [...diskFiles].filter(([id]) => !dbById.has(id));
        for await (const chunk of inChunks(newEntries, INDEX_CHUNK)) {
            const parsed: EmailFileRow[] = [];
            for (const [id, fileName] of chunk) {
                // One unreadable .eml must not drop the rest of the chunk, and an ENOENT is a benign mid-sync race.
                try {
                    const file = this.getMessageFile(mailbox, fileName);
                    parsed.push({
                        ...(await parseEml(id, mailbox, file)),
                        filename: fileName,
                        receivedAt: (await file.stat()).mtime,
                        ...emailFlagsOf(fileName),
                    });
                } catch (e: unknown) {
                    if (!isEnoent(e))
                        console.warn(
                            `reconcileMailbox: failed to parse ${fileName}:`,
                            e instanceof Error ? e.message : e,
                        );
                }
            }
            // An id with a row in another folder moved here, by a move a crash cut off before its row or by an IMAP
            // client, whose server files an unread message in new/. The upsert re-homes the row and credits its bytes.
            const ids = parsed.map((p) => p.id);
            const movedFrom = new Map(this.db.getSummaries(ids).map((row) => [row.id, row]));
            this.db.insertEmails(parsed);
            this.indexBytes += parsed.reduce((sum, p) => sum + p.size - (movedFrom.get(p.id)?.size ?? 0), 0);
            const moved: RenamedMessage[] = [];
            const received: EmailSummary[] = [];
            for (const row of this.db.getSummaries(ids)) {
                const from = movedFrom.get(row.id);
                if (from) moved.push({ email: row, from: from.mailbox });
                else received.push(row);
            }
            this.events.moved(moved);
            this.events.received(received, false);
        }

        // A row without a received time reads it from its file, as a rebuilt index would.
        const received: { id: string; receivedAt: Date }[] = [];
        for (const record of dbRecords) {
            const fileName = diskFiles.get(record.id);
            if (record.receivedAt.getTime() !== RECEIVED_AT_MISSING.getTime() || !fileName) continue;
            try {
                received.push({
                    id: record.id,
                    receivedAt: (await this.getMessageFile(mailbox, fileName).stat()).mtime,
                });
            } catch (e: unknown) {
                if (!isEnoent(e)) throw e;
            }
        }
        this.db.setReceivedAt(received);

        const renamed = dbRecords.flatMap(({ id, filename }) => {
            const diskFilename = diskFiles.get(id);
            return diskFilename && diskFilename !== filename
                ? [{ id, mailbox, filename: diskFilename, ...emailFlagsOf(diskFilename) }]
                : [];
        });
        for await (const chunk of inChunks(renamed, INDEX_CHUNK)) {
            this.db.updateFiles(chunk);
            this.events.flagsChanged(this.db.getSummaries(chunk.map(({ id }) => id)));
        }

        const gone = dbRecords.filter((record) => !diskFiles.has(record.id));
        for await (const chunk of inChunks(gone, INDEX_CHUNK)) {
            this.dropRows(chunk);
            this.events.deleted(chunk.map(({ id }) => ({ id, mailbox })));
        }
    }

    // Left behind, the older file could win a later pass over every save after it, and come back after a send or a
    // delete. A name a rename just retired stats as absent, so its live twin wins.
    private async keepNewerDraftFile(a: string, b: string): Promise<string> {
        const cur = this.curOf(MAILBOX_DRAFTS);
        const modified = (name: string) =>
            this.storage.stat(path.join(cur, name)).then(
                (stats) => stats.mtimeMs,
                () => 0,
            );
        const [newer, older] = (await modified(a)) > (await modified(b)) ? [a, b] : [b, a];
        await this.storage.unlinkDurable(path.join(cur, older));
        return newer;
    }

    // -- Draft temp staging --

    public async persistDraftTemp(
        write: (writer: FileSink) => Promise<number>,
        filename: string,
        contentType: string,
    ): Promise<DraftAttachmentUpload> {
        await this.storage.mkdir(DRAFT_ATTACHMENTS_DIR);
        const tempId = crypto.randomUUID();
        const writer = this.storage.file(this.getDraftTempPath(tempId)).writer({ highWaterMark: 256 * 1024 });
        let size: number;
        try {
            size = await write(writer);
            await writer.end();
        } catch (e) {
            try {
                await writer.end();
            } catch {}
            await this.cleanupDraftTemp(tempId);
            throw e;
        }
        // As the saved part will be named, so a send that names its upload finds the part.
        const meta = { filename: mailAttachmentName({ filename, contentType }, 0), size, contentType };
        try {
            await this.storage.write(this.getDraftTempMetaPath(tempId), JSON.stringify(meta));
        } catch (e) {
            await this.cleanupDraftTemp(tempId);
            throw e;
        }
        await this.recountStaged();
        return { tempId, ...meta };
    }

    public async readDraftTempFile(
        tempId: string,
    ): Promise<{ content: Buffer; filename: string; contentType: string } | null> {
        const file = this.storage.file(this.getDraftTempPath(tempId));
        if (!(await file.exists())) return null;
        const meta: { filename: string; contentType: string } = await this.storage
            .file(this.getDraftTempMetaPath(tempId))
            .json();
        return {
            content: Buffer.from(await file.arrayBuffer()),
            filename: meta.filename,
            contentType: meta.contentType,
        };
    }

    private getDraftTempPath(tempId: string): string {
        return path.join(DRAFT_ATTACHMENTS_DIR, safeFileId(tempId));
    }

    private getDraftTempMetaPath(tempId: string): string {
        return `${this.getDraftTempPath(tempId)}.json`;
    }

    public async cleanupDraftTemp(tempId: string): Promise<void> {
        await this.storage.unlink(this.getDraftTempPath(tempId)).catch(() => {});
        await this.storage.unlink(this.getDraftTempMetaPath(tempId)).catch(() => {});
        await this.recountStaged();
    }

    // A crash between a staged write and its rename strands a `tmp/` file, and standalone mode has no Dovecot to sweep
    // it. An attachment staged for a draft nobody saved goes the same way.
    public async cleanupStaleTemps(): Promise<void> {
        for (const mailbox of await this.listMailboxPaths()) {
            const tmpDir = path.join(this.mailboxDir(mailbox), PATHS.MAIL.TMP);
            await this.storage.sweepStale(tmpDir, STALE_MAILDIR_TEMP_MAX_AGE_MS);
        }
        await this.storage.sweepStale(DRAFT_ATTACHMENTS_DIR, DRAFT_ATTACHMENT_MAX_AGE_MS);
        await this.recountStaged();
    }

    // The rows drop in an ordinary sync, as after an IMAP expunge, which a home close already waits for.
    public async expireJunk(): Promise<void> {
        for (const subdir of [PATHS.MAIL.NEW, PATHS.MAIL.CUR]) {
            await this.storage.sweepStale(path.join(this.mailboxDir(MAILBOX_JUNK), subdir), JUNK_MAX_AGE_MS);
        }
        await this.reconcileMailbox(MAILBOX_JUNK);
    }

    // -- Maildir filesystem primitives --

    private async mailboxExists(mailbox: string): Promise<boolean> {
        return this.storage.dirExists(this.mailboxDir(mailbox));
    }

    // A `.Folder` whose name Eigen cannot address is skipped: Dovecot accepts names this store does not.
    private async listMailboxPaths(): Promise<string[]> {
        const standard: string[] = [];
        for (const name of STANDARD_MAILBOXES) {
            if (await this.mailboxExists(name)) standard.push(name);
        }

        const custom: string[] = [];
        for (const entry of await this.storage.readdir(this.basePath, { withFileTypes: true })) {
            if (!entry.isDirectory() || !entry.name.startsWith('.')) continue;
            const mailbox = entry.name.slice(1);
            if (isStandardMailbox(mailbox) || !isValidMailboxPath(mailbox)) continue;
            custom.push(mailbox);
        }
        return [...standard, ...custom.sort()];
    }

    private async createMailboxDir(mailbox: string): Promise<void> {
        const mailboxPath = this.mailboxDir(mailbox);
        const isInbox = mailbox === MAILBOX_INBOX;
        await this.storage.mkdir(mailboxPath);
        await this.storage.mkdir(path.join(mailboxPath, PATHS.MAIL.CUR));
        await this.storage.mkdir(path.join(mailboxPath, PATHS.MAIL.NEW));
        await this.storage.mkdir(path.join(mailboxPath, PATHS.MAIL.TMP));
        if (!isInbox) {
            await this.storage.write(path.join(mailboxPath, 'maildirfolder'), '');
        }
        await this.storage.syncDir(mailboxPath);
        // A crash that loses the root's entry for the folder would lose the mail filed in it since.
        if (!isInbox) await this.storage.syncDir(this.basePath);
    }

    // Maildir delivery: staged in `tmp/` and fsynced, then renamed into `cur/`, since Eigen knows the flags of what it
    // writes. The mtime is set in `tmp/`, so the file never shows a time other than the one its row holds.
    private async deliver(mailbox: string, filename: string, bytes: Buffer, receivedAt: Date): Promise<void> {
        const mailboxPath = this.mailboxDir(mailbox);
        const tmpPath = path.join(mailboxPath, PATHS.MAIL.TMP, filename);
        await this.storage.writeDurable(tmpPath, bytes, receivedAt);
        await this.storage.mkdir(path.join(mailboxPath, PATHS.MAIL.CUR));
        await this.storage.renameDurable(tmpPath, path.join(mailboxPath, PATHS.MAIL.CUR, filename));
    }

    private async moveNewToCur(mailbox: string): Promise<void> {
        const mailboxPath = this.mailboxDir(mailbox);
        const newPath = path.join(mailboxPath, PATHS.MAIL.NEW);
        if (!(await this.storage.dirExists(newPath))) return;

        const curPath = path.join(mailboxPath, PATHS.MAIL.CUR);
        let moved = false;
        for (const fileName of await this.storage.readdir(newPath)) {
            if (fileName.startsWith('.')) continue;
            const src = path.join(newPath, fileName);
            const curName = fileName.includes(':') ? fileName : `${fileName}:2,`;
            // A folder an IMAP client deletes meanwhile must not come back as a bare cur/, so it is made only to take a
            // file.
            if (!moved) await this.storage.mkdir(curPath);
            try {
                await this.storage.rename(src, path.join(curPath, curName));
                moved = true;
            } catch (e: unknown) {
                // A message another sync already moved is gone, not a failure; anything else fails the pass.
                if (!isEnoent(e)) throw e;
            }
        }
        // The guarantee is per directory, not per rename, so a cold sync of a large new/ pays one fsync.
        if (moved) await this.storage.syncDir(curPath);
    }

    public getMessageFile(mailbox: string, filename: string, subdir: string = PATHS.MAIL.CUR): BunFile {
        return this.storage.file(path.join(this.mailboxDir(mailbox), subdir, filename));
    }

    private async namesById(mailbox: string, subdir?: string): Promise<Map<string, string>> {
        return new Map((await this.namesIn(mailbox, subdir)).map((name) => [getMailIDfromFileName(name), name]));
    }

    // Only a folder known gone is empty: on any other error, such as EACCES, a sync would drop every row.
    private async namesIn(mailbox: string, subdir: string = PATHS.MAIL.CUR): Promise<string[]> {
        try {
            return await this.storage.readdir(path.join(this.mailboxDir(mailbox), subdir));
        } catch (e: unknown) {
            if (isEnoent(e)) return [];
            throw e;
        }
    }

    // A folder's message files, new/ before cur/. A name starting with a dot is no message, and a link is passed by, a
    // linked new/ or cur/ too, as it can point out of the Maildir.
    private async *messageFiles(folder: string): AsyncGenerator<string> {
        const subdirs = (await unlessGone(this.storage.readdir(folder, { withFileTypes: true }))) ?? [];
        for (const subdir of [PATHS.MAIL.NEW, PATHS.MAIL.CUR]) {
            if (!subdirs.some((entry) => entry.name === subdir && entry.isDirectory())) continue;
            const dir = path.join(folder, subdir);
            for (const entry of (await unlessGone(this.storage.readdir(dir, { withFileTypes: true }))) ?? []) {
                if (entry.isFile() && !entry.name.startsWith('.')) yield path.join(dir, entry.name);
            }
        }
    }

    private curOf(mailbox: string): string {
        return path.join(this.mailboxDir(mailbox), PATHS.MAIL.CUR);
    }

    private mailboxDir(mailbox: string): string {
        if (!isValidMailboxPath(mailbox)) throw new ApiError(400, `Invalid mailbox name: ${mailbox}`);
        return maildirFolder(this.basePath, mailbox);
    }

    private getMailboxInfo(mailboxName: string, allMailboxes: readonly string[]): MaildirMailbox {
        return {
            path: mailboxName,
            flags: mailboxListFlags(mailboxName, allMailboxes),
            total: this.db.getEmailsCount(mailboxName),
            unread: this.db.getEmailsCountUnread(mailboxName),
        };
    }
}
