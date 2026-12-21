// MaildirStore keeps a Home's mail as plain files in the Maildir layout, the same folders the IMAP
// server reads, so Eigen and other mail apps always see the same mail. Next to the files it keeps an
// index database for fast lists and search. The mail part of a Home reads, writes and moves messages
// and drafts through it, and makes, renames and deletes folders. A Home with no mailbox here opens
// neither, and only counts what it kept.

import type { FSWatcher } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { JUNK_MAX_AGE_DAYS } from '@workspace/lib/constants/mail';
import {
    encodeModifiedUtf7,
    isStandardMailbox,
    MAILBOX_DRAFTS,
    MAILBOX_INBOX,
    MAILBOX_JUNK,
    MAILBOX_SENT,
    MAILBOX_TRASH,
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
import { mailboxNameProblem } from '@workspace/lib/validation';
import type { BunFile, FileSink } from 'bun';
import { Semaphore } from '../../utils/semaphore';
import { PATHS } from '../config/paths';
import { isHostedAddress } from '../config/server-config';
import { ApiError, inChunks, isEnoent, isSafePathSegment, LocalFilesystem } from '../core';
import type { Home } from '../home';
import { indexedEmailOf, parseEml, parseEmlBytes, parseEmlForReader } from './mail-parse';
import type { MailExportItem, MailFlag, MailSearchOptions, MailStoreEvents, RenamedMessage } from './mail-store';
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
import { renameSubscriptions, subscribeMailbox, unsubscribeMailbox } from './subscriptions';

// The Maildir spec's own age: a `tmp/` file older than this is a crash leftover, never an in-flight write.
const STALE_MAILDIR_TEMP_MAX_AGE_MS = 36 * 60 * 60 * 1000;
// Every burst of mail SSE events re-lists the mailboxes, so a listing syncs an unwatched folder at most this often.
const BACKGROUND_RECONCILE_INTERVAL_MS = 60 * 1000;
// Sibling of the Maildir tree (not inside it) so Dovecot IMAP doesn't see it as a folder.
const DRAFT_ATTACHMENTS_DIR = 'draft-attachments';
// A deleted folder's directory waits here, beside the Maildir for the same reason, while what is left in it moves to
// Trash. Dovecot counts a folder deleted once its directory is gone, so one rename takes it from every mail app at once.
const DELETED_FOLDERS_DIR = 'deleted-folders';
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
// ext4 and APFS cap one directory entry at this many bytes, and a nested folder's whole `.parent.child` is one entry.
const DIR_NAME_MAX_BYTES = 255;
const MAILBOX_EXISTS = 'A folder with this name already exists';
const MAILBOX_NAME_TOO_LONG = 'The folder name is too long';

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

// A name as a person typed it, spelled as Dovecot spells it on disk. Folded to NFC, so `é` typed two ways is one folder.
function folderName(typed: string): string {
    const name = typed.trim().normalize('NFC');
    const problem = mailboxNameProblem(name);
    if (problem) throw new ApiError(400, problem);
    const encoded = encodeModifiedUtf7(name);
    if (encoded.length > MAILBOX_SEGMENT_MAX_LENGTH) throw new ApiError(400, MAILBOX_NAME_TOO_LONG);
    if (!isValidMailboxPath(encoded)) throw new ApiError(400, `Invalid mailbox name: ${name}`);
    return encoded;
}

// The folder itself or one nested under it, by its exact name.
function isInFolder(mailbox: string, folder: string): boolean {
    return mailbox === folder || mailbox.startsWith(`${folder}.`);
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

    // Refused in any case, so on a case-insensitive disk such as APFS a new folder never lands on another one.
    public async createMailbox(name: string): Promise<MaildirMailbox> {
        const mailbox = folderName(name);
        await this.storeLock.run(async () => {
            const taken = (await this.folderPaths()).map((folder) => folder.toLowerCase());
            if (taken.includes(mailbox.toLowerCase())) throw new ApiError(409, MAILBOX_EXISTS);
            await this.createMailboxDir(mailbox);
        });
        await this.keepSubscribed(subscribeMailbox(this.storage, this.basePath, mailbox));
        return this.getMailboxInfo(mailbox, await this.listMailboxPaths());
    }

    // Renames the folder's own last segment, so it keeps its parent, and takes its subfolders along. Every target is
    // checked before the first rename, since Maildir++ allows a subfolder without its parent and a rename would silently
    // replace an empty directory. One rename per directory, so the rows of those already moved are written however
    // far it gets.
    public async renameMailbox(mailbox: string, name: string): Promise<MaildirMailbox> {
        if (isStandardMailbox(mailbox)) throw new ApiError(400, "A standard folder can't be renamed");
        const target = `${mailbox.slice(0, mailbox.lastIndexOf('.') + 1)}${folderName(name)}`;
        const renamed = await this.storeLock.run(async () => {
            const folders = await this.folderPaths();
            if (!folders.includes(mailbox)) throw new ApiError(404, `Mailbox '${mailbox}' not found`);
            if (target === mailbox) return false;
            // Sorted, so the folder goes before its subfolders.
            const moves = folders
                .filter((folder) => isInFolder(folder, mailbox))
                .sort()
                .map((from) => ({ from, to: target + from.slice(mailbox.length) }));
            const others = folders.filter((folder) => !isInFolder(folder, mailbox)).map((f) => f.toLowerCase());
            if (moves.some(({ to }) => others.includes(to.toLowerCase()))) throw new ApiError(409, MAILBOX_EXISTS);
            if (moves.some(({ to }) => Buffer.byteLength(`.${to}`) > DIR_NAME_MAX_BYTES)) {
                throw new ApiError(400, MAILBOX_NAME_TOO_LONG);
            }
            const moved: typeof moves = [];
            try {
                for (const move of moves) {
                    await this.storage.rename(this.folderDir(move.from), this.folderDir(move.to));
                    moved.push(move);
                }
            } finally {
                await this.storage.syncDir(this.basePath);
                this.db.renameMailboxRows(moved);
            }
            return true;
        });
        if (renamed) await this.keepSubscribed(renameSubscriptions(this.storage, this.basePath, mailbox, target));
        return this.getMailboxInfo(target, await this.listMailboxPaths());
    }

    // Its mail and that of its subfolders moves to Trash. Drained in place first, so rows and files agree at every yield
    // and a crash leaves a smaller folder. Then the folders go beside the Maildir in one lock hold, gone for every mail
    // app at once, and what arrived meanwhile is drained from there.
    public async deleteMailbox(mailbox: string): Promise<void> {
        if (isStandardMailbox(mailbox)) throw new ApiError(400, "A standard folder can't be deleted");
        const folders = await this.folderPaths();
        if (!folders.includes(mailbox)) throw new ApiError(404, `Mailbox '${mailbox}' not found`);
        for (const folder of folders.filter((each) => isInFolder(each, mailbox))) {
            await this.drain(this.folderDir(folder), folder);
        }
        const held = await this.storeLock.run(async () => {
            this.home.refuseIfClosing();
            // Read again, as a mail app may have added a subfolder, or another delete taken one.
            const gone = (await this.folderPaths()).filter((folder) => isInFolder(folder, mailbox));
            // Before the folders move, so no row names a held file: a row whose file the drain never found, or of one
            // that arrived since, which Trash's sync indexes again.
            for (const folder of gone) this.dropRows(this.db.listReconcileRows(folder));
            await this.storage.mkdir(DELETED_FOLDERS_DIR);
            const dirs: string[] = [];
            for (const folder of gone) {
                const dir = path.join(DELETED_FOLDERS_DIR, crypto.randomUUID());
                if ((await unlessGone(this.storage.rename(this.folderDir(folder), dir))) !== null) dirs.push(dir);
            }
            await this.storage.syncDir(DELETED_FOLDERS_DIR);
            await this.storage.syncDir(this.basePath);
            return dirs;
        });
        await this.keepSubscribed(unsubscribeMailbox(this.storage, this.basePath, mailbox));
        for (const dir of held) await this.removeHeld(dir);
    }

    // What a delete a crash cut off left beside the Maildir, out of every mail app's sight.
    public async drainHeldFolders(): Promise<void> {
        for (const name of (await unlessGone(this.storage.readdir(DELETED_FOLDERS_DIR))) ?? []) {
            await this.removeHeld(path.join(DELETED_FOLDERS_DIR, name));
        }
    }

    // Its `tmp/` and Dovecot's own files go with it, but only once no message is left, such as one whose move found
    // Trash gone: the next upkeep drains it again.
    private async removeHeld(dir: string): Promise<void> {
        await this.drain(dir);
        if ((await this.messageFiles(dir)).length > 0)
            throw new Error(`maildir: ${dir} still holds mail after its drain`);
        await fsp.rm(this.storage.absolutePath(dir), { recursive: true, force: true });
    }

    // Moves a folder's message files into Trash's cur/, a chunk per lock hold so deliveries go in between, and re-homes
    // the rows of `source`, the folder being drained, none for a held directory. By file, since a message that doesn't
    // parse has no row. A file whose id Trash or another folder has gets a fresh one, its file indexed by Trash's next
    // sync, so it never replaces a file in Trash nor takes another message's row.
    private async drain(dir: string, source?: string): Promise<void> {
        const trash = this.curOf(MAILBOX_TRASH);
        for await (const chunk of inChunks(await this.messageFiles(dir), INDEX_CHUNK)) {
            await this.storeLock.run(async () => {
                this.home.refuseIfClosing();
                // A mail app may have deleted Trash.
                if (!(await this.storage.dirExists(trash))) await this.createMailboxDir(MAILBOX_TRASH);
                const inTrash = new Set((await this.namesById(MAILBOX_TRASH)).keys());
                const rows = new Map(
                    this.db
                        .getFileRows(chunk.map((file) => getMailIDfromFileName(path.basename(file))))
                        .map((row) => [row.id, row]),
                );
                const moved: { filename: string; row?: EmailFileRow; collided: boolean }[] = [];
                for (const file of chunk) {
                    const name = path.basename(file);
                    const id = getMailIDfromFileName(name);
                    const found = rows.get(id);
                    const row = found?.mailbox === source ? found : undefined;
                    const collided = inTrash.has(id) || found !== row;
                    const suffix = name.slice(id.length);
                    const filename =
                        (collided ? createUniqueMessageId() : id) + (name.includes(':') ? suffix : `${suffix}:2,`);
                    // Not moved, such as when Trash went missing meanwhile: the caller finds the file still there.
                    if ((await unlessGone(this.storage.rename(file, path.join(trash, filename)))) === null) continue;
                    inTrash.add(getMailIDfromFileName(filename));
                    moved.push({ filename, row, collided });
                }
                await this.storage.syncDir(trash);
                for (const subdir of new Set(chunk.map((file) => path.dirname(file)))) {
                    await this.storage.syncDir(subdir);
                }
                this.db.updateFiles(
                    moved.flatMap(({ filename, row, collided }) =>
                        row && !collided
                            ? [{ id: row.id, mailbox: MAILBOX_TRASH, filename, ...emailFlagsOf(filename) }]
                            : [],
                    ),
                );
                this.dropRows(moved.flatMap(({ row, collided }) => (row && collided ? [row] : [])));
            });
        }
    }

    // A folder missing from the subscribed-only view is still in every mail app's full list, so a failed edit of
    // Dovecot's file never fails the change itself.
    private async keepSubscribed(edit: Promise<void>): Promise<void> {
        await edit.catch((err) => console.error('maildir: editing the subscriptions failed', err));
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

    // Each folder and then its messages, the standard folders first. Read from disk rather than the index, so a folder
    // Eigen can't address and a message that doesn't parse go in too.
    public async *exportMessages(): AsyncGenerator<MailExportItem> {
        const standard = STANDARD_MAILBOXES.map((mailbox) => maildirFolder('', mailbox));
        const sent = new Set<string>();
        let before: number;
        // No lock is held, so files and folders are renamed and moved meanwhile: look again until nothing new is found.
        do {
            before = sent.size;
            const found = (await this.folderPaths()).map((folder) => `.${folder}`);
            for (const dir of new Set([...standard, ...found.sort()])) {
                const folder = await unlessGone(this.storage.stat(path.join(this.basePath, dir)));
                if (!folder) continue;
                if (!sent.has(dir)) yield { dir, modified: folder.mtime };
                sent.add(dir);
                for (const file of await this.messageFiles(path.join(this.basePath, dir))) {
                    const id = getMailIDfromFileName(path.basename(file));
                    const key = `${dir}/${id}`;
                    if (sent.has(key)) continue;
                    const stat = await unlessGone(this.storage.stat(file));
                    const bytes = stat && (await unlessGone(this.storage.file(file).bytes()));
                    if (!bytes) continue;
                    sent.add(key);
                    yield { dir, modified: stat.mtime, message: { id, bytes } };
                }
            }
        } while (sent.size > before);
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

        const custom = (await this.folderPaths()).filter(
            (mailbox) => !isStandardMailbox(mailbox) && isValidMailboxPath(mailbox),
        );
        return [...standard, ...custom.sort()];
    }

    // Every folder directory by its name on disk, without its dot, a name the listing skips included.
    private async folderPaths(): Promise<string[]> {
        return (await this.storage.readdir(this.basePath, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory() && entry.name.startsWith('.'))
            .map((entry) => entry.name.slice(1));
    }

    // Unlike mailboxDir, it takes a name this store can't address, such as a subfolder a mail app ended in a space.
    private folderDir(folder: string): string {
        return path.join(this.basePath, `.${folder}`);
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
        return (await unlessGone(this.storage.readdir(path.join(this.mailboxDir(mailbox), subdir)))) ?? [];
    }

    // new/ before cur/, the way a message moves.
    private async messageFiles(dir: string): Promise<string[]> {
        const files: string[] = [];
        for (const subdir of [PATHS.MAIL.NEW, PATHS.MAIL.CUR]) {
            const parent = path.join(dir, subdir);
            for (const entry of (await unlessGone(this.storage.readdir(parent, { withFileTypes: true }))) ?? []) {
                if (entry.isFile() && !entry.name.startsWith('.')) files.push(path.join(parent, entry.name));
            }
        }
        return files;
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
