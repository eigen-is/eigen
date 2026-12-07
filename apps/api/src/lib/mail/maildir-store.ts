// MaildirStore keeps a user's mail as plain files in the Maildir layout, the same folders the IMAP
// server reads, so Eigen and other mail apps always see the same mail. Next to the files it keeps an
// index database for fast lists and search. The mail part of a Home reads, writes and moves
// messages and drafts through it.

import type { FSWatcher } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import {
    isStandardMailbox,
    MAILBOX_DRAFTS,
    MAILBOX_INBOX,
    MAILBOX_JUNK,
    mailboxListFlags,
    STANDARD_MAILBOXES,
} from '@workspace/lib/constants/mailboxes';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { Attachment, DraftAttachmentUpload, Email, EmailSummary, MaildirMailbox } from '@workspace/lib/types/mail';
import type { BunFile, FileSink } from 'bun';
import { Semaphore } from '../../utils/semaphore';
import { isMailAppEnabled } from '../config/env';
import { PATHS } from '../config/paths';
import { ApiError, eventLoopTurn, isEnoent, isSafePathSegment, LocalFilesystem } from '../core';
import type { Home } from '../home';
import { parseEml, parseEmlBytes, parseEmlForReader } from './mail-parse';
import type { MailFlag, MailSearchOptions, MailStoreEvents } from './mail-store';
import type { MessageFile } from './maildb';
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
// Every mail SSE event re-lists the mailboxes, so a non-standard folder's listing-kicked reconcile is throttled to this.
const BACKGROUND_RECONCILE_INTERVAL_MS = 60 * 1000;
// Sibling of the Maildir tree (not inside it) so Dovecot IMAP doesn't see it as a folder.
const DRAFT_ATTACHMENTS_DIR = 'draft-attachments';
// A file uploaded for a draft is folded into the draft at its next save: one older than this was abandoned.
const DRAFT_ATTACHMENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const JUNK_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// Messages a batch or a sync changes in one go, with a turn of the event loop between: one transaction per message
// dominates a cold index, and a change of thousands in one piece would hold the loop.
const INDEX_CHUNK = 250;

async function* inChunks<T>(items: readonly T[]): AsyncGenerator<T[]> {
    for (let i = 0; i < items.length; i += INDEX_CHUNK) {
        if (i > 0) await eventLoopTurn();
        yield items.slice(i, i + INDEX_CHUNK);
    }
}

// Staged attachments are charged to the mail quota, and both surfaces that report it walk them here.
function readDraftStagingSize(homeFs: LocalFilesystem): Promise<number> {
    return homeFs.dirSize(path.join(PATHS.MAIL.ROOT, DRAFT_ATTACHMENTS_DIR));
}

// The admin usage view reads this for a Home nobody booted, so it must count exactly what `MaildirStore.size()` counts.
export async function readMailTotalSize(homeFs: LocalFilesystem): Promise<number> {
    return readMailIndexSize(homeFs.absolutePath(PATHS.MAIL.DB)) + (await readDraftStagingSize(homeFs));
}

// Dovecot spells non-ASCII folder names in modified UTF-7 (`Ärger` is `.&AMQ-rger`), so the rule bans path breakage, not characters.
const MAILBOX_SEGMENT_MAX_CHARS = 200;
const CONTROL_CHARACTER = /\p{Cc}/u;

function isValidMailboxPath(mailbox: string): boolean {
    return mailbox
        .split(/[./]/)
        .every(
            (segment) =>
                segment.length > 0 &&
                segment.length <= MAILBOX_SEGMENT_MAX_CHARS &&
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

// What a batch changed, and the messages whose file it could not change.
type FileChanges = { changed: MessageFile[]; failed: BulkResult['failed'] };

// The reason a person sees says nothing of the error, which names the server's paths, so that is only logged.
const CHANGE_FAILED = "The message's file could not be changed";

function fileFailure(id: string, error: unknown): BulkResult['failed'][number] {
    console.error(`maildir: changing the file of message ${id} failed`, error);
    return { id, message: CHANGE_FAILED };
}

export class MaildirStore {
    private readonly basePath: string;
    public readonly storage: LocalFilesystem;
    private db!: MailDB;
    private events!: MailStoreEvents;
    private reconcilingMailboxes = new Map<string, Promise<void>>();
    // Mailboxes whose running sync was joined: the joiner's change may land after that pass read the folder.
    private reconcileAgain = new Set<string>();
    private lastReconcileStartedAt = new Map<string, number>();
    // Whether a delivered id was an arrival, read by whichever sync reaches the file first: this append's or a watcher's.
    private deliveries = new Map<string, boolean>();
    // Reconciliation (doReconcileMailbox) must not straddle a mutation's fs+db pair, or its delete phase drops just-moved rows.
    private storeLock = new Semaphore(1);
    // Keyed by watched directory, so a list can tell whether its folder still has both watchers.
    private watchers = new Map<string, FSWatcher>();
    // size() answers from memory: the quota gate calls it on every metered write, and a walk per call makes an N-card sync O(N²).
    private indexBytes = 0;
    private stagedBytes = 0;

    public constructor(private home: Home) {
        this.basePath = PATHS.MAIL.MAILDIR;
        this.storage = new LocalFilesystem(`${home.homeDir}/${PATHS.MAIL.ROOT}`);
    }

    // -- Lifecycle --

    // True when a fresh, empty store was created.
    public async init(events: MailStoreEvents): Promise<boolean> {
        this.events = events;
        // With mail off the store builds no Maildir and opens no index, yet the mail kept on disk still counts.
        if (!isMailAppEnabled()) {
            this.indexBytes = readMailIndexSize(this.home.fs.absolutePath(PATHS.MAIL.DB));
            await this.recountStaged();
            return false;
        }
        const isNew = !(await this.storage.dirExists(this.basePath));
        if (isNew) {
            await this.createStandardMailboxes();
        }
        this.db = new MailDB(this.home);
        await this.db.init();
        // Seeded once from the index and the staging dir; every row and staged file adjusts it thereafter.
        this.indexBytes = this.db.size();
        await this.recountStaged();
        return isNew;
    }

    public async destruct(): Promise<void> {
        // init() can throw before the db opens, and the home destructs regardless.
        if (this.db) {
            await this.db.destruct();
        }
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
        for (const mailbox of STANDARD_MAILBOXES) {
            if (!(await this.watchMailbox(mailbox))) continue;
            this.reconcileMailbox(mailbox).catch((err) => console.error('maildir: mailbox sync failed', err));
        }
    }

    // True when it attached a watcher: a subdir missing last time is retried, and only the caller that attached reconciles.
    private async watchMailbox(mailbox: string): Promise<boolean> {
        let attached = false;
        for (const subdir of [PATHS.MAIL.CUR, PATHS.MAIL.NEW]) {
            const dir = path.join(this.mailboxDir(mailbox), subdir);
            if (this.watchers.has(dir)) continue;
            // Read before the watch attaches, so a dir replaced in between costs a spare re-attach, never a dead watcher.
            const identity = await this.dirIdentity(dir);
            // A listing still in flight during teardown would re-attach what unwatch() just closed.
            if (identity === null || this.home.closing || this.watchers.has(dir)) continue;
            try {
                const watcher = this.storage.watch(dir, () => {
                    this.reconcileMailbox(mailbox).catch((err) => console.error('maildir: mailbox sync failed', err));
                    // inotify leaves a removed dir's handle dead without an error, and a dir recreated since is another dir.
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

    // The staging dir holds one compose session at most, so a re-walk is free and, unlike a running delta, cannot drift.
    private async recountStaged(): Promise<void> {
        this.stagedBytes = await readDraftStagingSize(this.home.fs);
    }

    public search(opts: MailSearchOptions): EmailSummary[] {
        return this.db.searchMail(opts);
    }

    // -- Mailbox operations --

    public async mailboxesList(): Promise<MaildirMailbox[]> {
        const mailboxes: MaildirMailbox[] = [];
        // Also gives a standard folder that was recreated since its watcher back.
        await this.watch();
        const paths = await this.listMailboxPaths();
        for (const name of paths) {
            // Counts come from the index. A folder outside the standard six has no watcher, because each one
            // spends the per-user inotify limit that every home shares. It reconciles here instead.
            const lastSync = this.lastReconcileStartedAt.get(name) ?? 0;
            if (!isStandardMailbox(name) && Date.now() - lastSync >= BACKGROUND_RECONCILE_INTERVAL_MS) {
                this.reconcileMailbox(name).catch((err) =>
                    console.error('maildir: background mailbox sync failed', err),
                );
            }
            mailboxes.push(this.getMailboxInfo(name, paths));
        }
        return mailboxes;
    }

    public async listMessages(
        mailbox: string,
        opts: { limit: number; before?: { receivedAt: Date; id: string } },
    ): Promise<EmailSummary[]> {
        if (!(await this.mailboxExists(mailbox))) {
            throw new ApiError(404, `Mailbox '${mailbox}' not found`);
        }
        // Only an open that finds no rows, or a row without a received time, blocks: otherwise the DB answers at once and
        // the sync's SSE events carry what changed. A watched folder syncs from its watcher, and a page after the first
        // starts no sync, since the first page started one.
        if (this.db.getEmailsCount(mailbox) === 0 || this.db.hasRowsWithoutReceivedAt(mailbox)) {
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
        return this.db.getEmail(messageId);
    }

    public unreadCount(mailbox: string): number {
        return this.db.getEmailsCountUnread(mailbox);
    }

    // null means "no summary row" only: a parse, read or DB fault propagates rather than masking as a missing message.
    public async getMessage(messageId: string): Promise<Email | null> {
        const cached = this.db.getEmail(messageId);
        if (!cached) return null;

        const parsed = await parseEmlForReader(
            messageId,
            cached.mailbox,
            this.getMessageFile(cached.mailbox, cached.filename),
            cached.isDraft,
        );
        return { ...parsed, ...cached };
    }

    public async getRawMessage(messageId: string): Promise<ArrayBuffer> {
        const email = this.db.getEmail(messageId);
        if (!email) throw new ApiError(404, `Email '${messageId}' not found`);
        return this.getMessageFile(email.mailbox, email.filename).arrayBuffer();
    }

    public async getAttachments(messageId: string): Promise<Attachment[]> {
        const email = this.db.getEmail(messageId);
        if (!email) throw new ApiError(404, `Message '${messageId}' not found`);
        return (await parseEml(messageId, email.mailbox, this.getMessageFile(email.mailbox, email.filename)))
            .attachments;
    }

    // skipReconcile leaves discovery to the next pass. arrival: false is a message the user placed there, indexed and
    // broadcast but not mail arriving, so it reaches `received` as not new. receivedAt backdates the file, now by default.
    public async append(
        mailbox: string,
        message: Buffer,
        opts?: { skipReconcile?: boolean; arrival?: boolean; receivedAt?: Date },
    ): Promise<string> {
        const uniqueId = createUniqueMessageId();
        // Recorded before the file lands: a watcher-driven sync can reach it first and must find the flag.
        this.deliveries.set(uniqueId, opts?.arrival ?? true);
        try {
            // Lock covers only the delivery — the follow-up reconcile takes the lock itself.
            await this.storeLock.run(() =>
                this.deliver(mailbox, PATHS.MAIL.NEW, `${uniqueId},S=${message.byteLength}`, message, opts?.receivedAt),
            );
        } catch (e) {
            this.deliveries.delete(uniqueId);
            throw e;
        }
        if (!opts?.skipReconcile) await this.reconcileMailbox(mailbox);
        return uniqueId;
    }

    public async saveDraft(bytes: Buffer, messageId: string): Promise<Email> {
        // Parsed off the lock: these bytes are exactly what parseEml would read back from the delivered file.
        const parsed = parseEmlBytes(messageId, MAILBOX_DRAFTS, bytes);

        // The file write and the row stay one step, or a watcher sync ingests the draft first and fires a spurious received.
        return this.storeLock.run(async () => {
            const replaced = this.db.getEmail(messageId);
            // A stale tab or a replayed send names a message that has left Drafts: saving it would take it out of Sent.
            if (replaced && !replaced.isDraft) throw new ApiError(409, 'This message is no longer a draft');

            // Straight into cur/: Eigen placed it there itself, with the flags already in the name. Dovecot keys a UID on the
            // name before the `:`, so the stamp makes every save a new message to IMAP, even one that keeps the byte size.
            const filename = buildMaildirFilename(
                `${messageId},M=${crypto.randomUUID()}`,
                { draft: true, seen: true },
                bytes.byteLength,
            );
            // The save's own clock: a stat after the rename fails once a client renames the file first.
            const receivedAt = new Date();
            await this.deliver(MAILBOX_DRAFTS, PATHS.MAIL.CUR, filename, bytes, receivedAt);

            const saved: Email = { ...parsed, filename, receivedAt, ...emailFlagsOf(filename) };
            this.db.insertEmails([saved]);
            this.indexBytes += saved.size - (replaced?.size ?? 0);
            // The old file goes last, so a crash leaves the draft twice and never not at all. A sync keeps the newer.
            if (replaced) {
                await this.storage.unlinkDurable(path.join(this.curOf(replaced.mailbox), replaced.filename));
            }
            return saved;
        });
    }

    public async delete(messageIds: readonly string[]): Promise<FileChanges> {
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

    // Flags change in the same rename, so a save queued on the lock never finds a sent message that is still a draft. A
    // message already in the target stays where it is.
    public async move(
        messageIds: readonly string[],
        targetMailbox: string,
        flags: Partial<Record<MailFlag, boolean>> = {},
    ): Promise<FileChanges> {
        return this.storeLock.run(async () => {
            if (!(await this.mailboxExists(targetMailbox))) {
                throw new ApiError(404, `Target mailbox '${targetMailbox}' not found`);
            }
            return this.renameFiles(messageIds, (email) =>
                email.mailbox === targetMailbox
                    ? undefined
                    : { mailbox: targetMailbox, filename: filenameWithFlags(email.filename, flags) },
            );
        });
    }

    public async setFlags(
        messageIds: readonly string[],
        flags: Partial<Record<MailFlag, boolean>>,
    ): Promise<FileChanges> {
        return this.storeLock.run(() =>
            this.renameFiles(messageIds, (email) => {
                const filename = filenameWithFlags(email.filename, flags);
                return filename === email.filename ? undefined : { mailbox: email.mailbox, filename };
            }),
        );
    }

    // Renames each message's file to where `destination` says, or skips it when that says nothing.
    private renameFiles(
        messageIds: readonly string[],
        destination: (email: MessageFile) => { mailbox: string; filename: string } | undefined,
    ): Promise<FileChanges> {
        return this.changeFiles(
            messageIds,
            async (email, filename) => {
                const to = destination({ ...email, filename });
                if (!to) return undefined;
                const from = this.curOf(email.mailbox);
                const target = this.curOf(to.mailbox);
                // Not storage.rename, which makes a missing folder: one an IMAP client deleted mid-batch would come back
                // without new/, tmp/ or its marker. A target that is gone fails the message instead.
                await fsPromises.rename(
                    this.storage.absolutePath(path.join(from, filename)),
                    this.storage.absolutePath(path.join(target, to.filename)),
                );
                // The destination is fsynced before the folder the file left, or a crash could lose it from both.
                return { folders: [target, from], row: { id: email.id, ...to } };
            },
            (renamed) => this.db.updateFiles(renamed),
        );
    }

    // The caller holds the lock. Each chunk changes its files, fsyncs their folders and only then writes its rows, so at
    // every yield the rows name the files on disk. A file an IMAP client renamed is found by its id. A message whose
    // file is gone under every name, its folder included, is skipped and loses its row, as the folder's next sync would.
    private async changeFiles<Row>(
        messageIds: readonly string[],
        change: (email: MessageFile, filename: string) => Promise<{ folders: string[]; row: Row } | undefined>,
        index: (rows: Row[]) => void,
    ): Promise<FileChanges> {
        const changes: FileChanges = { changed: [], failed: [] };
        // A folder's names by id, read once per batch and only when a file is not where its row says.
        const onDisk = new Map<string, Map<string, string>>();
        const nameOnDisk = async (email: MessageFile) => {
            const cur = this.curOf(email.mailbox);
            let names = onDisk.get(cur);
            if (!names) {
                const found = await this.storage.readdir(cur).catch((e: unknown) => {
                    if (isEnoent(e)) return [];
                    throw e;
                });
                names = new Map(found.map((name) => [getMailIDfromFileName(name), name]));
                onDisk.set(cur, names);
            }
            return names.get(email.id);
        };
        const files = this.db.getFiles(messageIds);
        let started = 0;
        for await (const chunk of inChunks(files)) {
            started += chunk.length;
            const folders = new Set<string>();
            const rows: Row[] = [];
            const changed: MessageFile[] = [];
            const gone: MessageFile[] = [];
            for (const email of chunk) {
                let result: { folders: string[]; row: Row } | undefined;
                try {
                    try {
                        result = await change(email, email.filename);
                    } catch (e: unknown) {
                        if (!isEnoent(e)) throw e;
                        const filename = await nameOnDisk(email);
                        if (filename === undefined) {
                            gone.push(email);
                            continue;
                        }
                        result = await change(email, filename);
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
            changes.changed.push(...changed);
            for (const { id, mailbox } of gone) this.events.deleted(id, mailbox);
        }
        return changes;
    }

    private dropRows(rows: readonly Pick<MessageFile, 'id' | 'size'>[]): void {
        this.db.deleteEmails(rows.map((row) => row.id));
        this.indexBytes -= rows.reduce((sum, row) => sum + row.size, 0);
    }

    // -- Sync --

    private async reconcileMailbox(mailbox: string): Promise<void> {
        // A watcher's fire-and-forget sync started during teardown would query a closed db.
        if (this.home.closing) return;
        this.lastReconcileStartedAt.set(mailbox, Date.now());
        const running = this.reconcilingMailboxes.get(mailbox);
        if (running) {
            this.reconcileAgain.add(mailbox);
            return running;
        }

        // Cleared inside the lock, so a caller that joins a pass still waiting for the lock costs no extra one.
        const promise = (async () => {
            try {
                do {
                    await this.storeLock.run(() => {
                        this.reconcileAgain.delete(mailbox);
                        return this.doReconcileMailbox(mailbox);
                    });
                } while (this.reconcileAgain.has(mailbox) && !this.home.closing);
            } finally {
                // In the same turn as the last check, so nobody joins a loop that already ended.
                this.reconcilingMailboxes.delete(mailbox);
            }
        })();
        this.reconcilingMailboxes.set(mailbox, promise);
        return promise;
    }

    private async doReconcileMailbox(mailbox: string): Promise<void> {
        const delivered = await this.moveNewToCur(mailbox);

        const diskFiles = new Map<string, string>();
        const curPath = this.curOf(mailbox);
        const curFiles = (await this.storage.dirExists(curPath)) ? await this.storage.readdir(curPath) : [];
        for (const fileName of curFiles) {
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
        // A mailbox with no rows yet is indexed for the first time: what it finds was discovered, not delivered.
        const indexed = dbRecords.length > 0;

        // `received` waits on each chunk's commit.
        const newEntries = [...diskFiles].filter(([id]) => !dbById.has(id));
        for await (const chunk of inChunks(newEntries)) {
            // events.received needs the full parse (`from`) for the notification, while insertEmails reads only the summary.
            const parsed: Email[] = [];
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
                    this.deliveries.delete(id);
                    if (!isEnoent(e))
                        console.warn(
                            `reconcileMailbox: failed to parse ${fileName}:`,
                            e instanceof Error ? e.message : e,
                        );
                }
            }
            // An id with a row in another folder moved here, by a move a crash cut off before its row or by an IMAP
            // client, whose server files an unread message in new/. The upsert re-homes the row and credits its bytes.
            const movedFrom = new Map(this.db.getFiles(parsed.map((p) => p.id)).map((row) => [row.id, row]));
            this.db.insertEmails(parsed);
            this.indexBytes += parsed.reduce((sum, p) => sum + p.size - (movedFrom.get(p.id)?.size ?? 0), 0);
            for (const p of parsed) {
                const arrival = this.deliveries.get(p.id);
                this.deliveries.delete(p.id);
                const from = movedFrom.get(p.id);
                if (from) this.events.moved(p.id, from.mailbox, mailbox);
                else this.events.received(p, arrival ?? (indexed && delivered.has(p.id)));
            }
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
            return diskFilename && diskFilename !== filename ? [{ id, mailbox, filename: diskFilename }] : [];
        });
        for await (const chunk of inChunks(renamed)) {
            this.db.updateFiles(chunk);
            for (const { id } of chunk) this.events.flagsChanged(id, mailbox);
        }

        const gone = dbRecords.filter((record) => !diskFiles.has(record.id));
        for await (const chunk of inChunks(gone)) {
            this.dropRows(chunk);
            for (const { id } of chunk) this.events.deleted(id, mailbox);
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
        if (!(await this.storage.dirExists(DRAFT_ATTACHMENTS_DIR))) {
            await this.storage.mkdir(DRAFT_ATTACHMENTS_DIR);
        }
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
        const meta = { filename, size, contentType };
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
        const tempPath = this.getDraftTempPath(tempId);
        const metaPath = this.getDraftTempMetaPath(tempId);
        const file = this.storage.file(tempPath);
        if (!(await file.exists())) return null;
        const metaFile = this.storage.file(metaPath);
        const meta: { filename: string; contentType: string } = (await metaFile.exists())
            ? await metaFile.json()
            : { filename: tempId, contentType: 'application/octet-stream' };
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

    // A crash between a staged write and its rename strands a `tmp/` file, and standalone mode has no Dovecot to sweep it.
    // An attachment staged for a draft nobody saved goes the same way.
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

    private async createStandardMailboxes(): Promise<void> {
        for (const mailbox of STANDARD_MAILBOXES) {
            if (!(await this.storage.dirExists(this.mailboxDir(mailbox)))) {
                await this.createMailboxDir(mailbox);
            }
        }

        const subscriptions = `${STANDARD_MAILBOXES.filter((m) => m !== MAILBOX_INBOX).join('\n')}\n`;
        await this.storage.writeAtomic(path.join(this.basePath, 'subscriptions'), subscriptions);
    }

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
        // A crash that loses the root's entry for the folder strands the index rows of a folder no enumeration reaches.
        if (!isInbox) await this.storage.syncDir(this.basePath);
    }

    // Maildir delivery: staged in `tmp/` and fsynced, then renamed into `new` for an arrival or `cur` for Eigen's own write.
    // A backdated file gets its mtime in `tmp/`, so no sync can index it with the time of the write.
    private async deliver(
        mailbox: string,
        subdir: 'new' | 'cur',
        filename: string,
        bytes: Buffer,
        receivedAt?: Date,
    ): Promise<void> {
        const mailboxPath = this.mailboxDir(mailbox);
        const tmpPath = path.join(mailboxPath, PATHS.MAIL.TMP, filename);
        await this.storage.writeDurable(tmpPath, bytes, receivedAt);
        await this.storage.renameDurable(tmpPath, path.join(mailboxPath, subdir, filename));
    }

    // The ids it moved: only a delivery lands in new/, as Eigen's own writes and an IMAP client's filing of a read
    // message land in cur/.
    private async moveNewToCur(mailbox: string): Promise<Set<string>> {
        const moved = new Set<string>();
        const mailboxPath = this.mailboxDir(mailbox);
        const newPath = path.join(mailboxPath, PATHS.MAIL.NEW);
        if (!(await this.storage.dirExists(newPath))) return moved;

        const curPath = path.join(mailboxPath, PATHS.MAIL.CUR);
        for (const fileName of await this.storage.readdir(newPath)) {
            if (fileName.startsWith('.')) continue;
            const src = path.join(newPath, fileName);
            const curName = fileName.includes(':') ? fileName : `${fileName}:2,`;
            try {
                await this.storage.rename(src, path.join(curPath, curName));
                moved.add(getMailIDfromFileName(fileName));
            } catch (e: unknown) {
                // A message another sync already moved is gone, not a failure; anything else fails the pass.
                if (!isEnoent(e)) throw e;
            }
        }
        // The guarantee is per directory, not per rename, so a cold sync of a large new/ pays one fsync.
        if (moved.size > 0) await this.storage.syncDir(curPath);
        return moved;
    }

    public getMessageFile(mailbox: string, filename: string): BunFile {
        return this.storage.file(path.join(this.curOf(mailbox), filename));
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
