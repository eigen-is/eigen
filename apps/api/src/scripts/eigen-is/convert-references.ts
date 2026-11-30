// Converts the people that chat, comment and Stickies data from before Eigen 0.5.0 name by address, on eigen.is only:
// a message's author, a whisper's reader and an emote's person, a comment's assignee, resolver and last author, and
// the creator of a card or a Stickies column. A member's address becomes the id of whoever holds it now; any other
// value stays, and the report says why. It reaches each container through the home's own mounts, so a database
// migrates and syncs back as on any open, and a card changes by a Yjs update. The convert-eigen-is script runs it.

import { builtInEmote } from '@workspace/lib/chat/format-preview';
import { getItemMapRoot } from '@workspace/lib/collab/yjs-utils';
import { commentMapName } from '@workspace/lib/types/comments';
import type { DriveCollabType, DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_TYPE_CHAT, DRIVE_TYPE_STICKIES, isCollabType, isDocumentType } from '@workspace/lib/types/drive';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import { eq, like, or } from 'drizzle-orm';
import * as Y from 'yjs';
import { describeError } from '../../lib/backup/errors';
import { mountIdsIn } from '../../lib/backup/materialize-mount';
import { COMMENT_INDEX_DB_CONFIG } from '../../lib/chat/comment-db-config';
import { comments } from '../../lib/chat/comment-schema';
import { CHAT_ROOM_DB_CONFIG } from '../../lib/chat/db-config';
import { messages } from '../../lib/chat/schema';
import { isMemberDomainAddress } from '../../lib/config/server-config';
import { ApiError } from '../../lib/core';
import type { Home } from '../../lib/home';
import { evictHome, openHome } from '../../lib/home/get-home';
import type { Mount } from '../../lib/mount';
import { CONTAINER_COMMENTS_DB, CONTAINER_DATA_DB } from '../../lib/mount/container-dbs';
import { errnoOf } from '../../lib/storage/deadline';
import { isGuest } from '../../lib/user/guest';
import { referenceOfUser } from '../../lib/user/references';
import { getUserByEmail } from '../../lib/user/user';

export type ConversionReport = {
    // The homes that opened.
    walked: number;
    // What changed, or in a dry run what would.
    homes: number;
    containers: number;
    rows: number;
    cards: number;
    // Every stored value that stays though it is no reference of 0.5.0's own making, and why.
    left: Map<string, string>;
    // What the walk did not open, and why.
    skipped: string[];
};

export type ConversionRun = {
    dryRun: boolean;
    report: ConversionReport;
    // Each address asked about, and the member's id it becomes, or null when it stays.
    answers: Map<string, Reference | null>;
};

type Changes = { rows: number; cards: number };

export function startRun(dryRun: boolean): ConversionRun {
    return {
        dryRun,
        report: { walked: 0, homes: 0, containers: 0, rows: 0, cards: 0, left: new Map(), skipped: [] },
        answers: new Map(),
    };
}

// Opens the home, converts it and closes it again, so the run holds one home at a time.
export async function convertOwner(ownerId: string, run: ConversionRun): Promise<void> {
    try {
        const home = await openHome(ownerId);
        const open = new Set(home.drive.getMounts().map((mount) => mount.id));
        for (const mountId of mountIdsIn(home.homeDir).filter((id) => !open.has(id))) {
            run.report.skipped.push(`${ownerId} ${mountId}: the drive is switched off or did not start`);
        }
        await home.withHomeHeld(() => convertHome(ownerId, home, run));
        run.report.walked++;
    } catch (error) {
        run.report.skipped.push(`${ownerId}: ${describeError(error)}`);
    } finally {
        await evictHome(ownerId);
    }
}

// Every container in the home's drives, the threads inside documents included. One that fails is reported and the
// walk goes on, so a run again converts only what is left. A drive that fails as a whole is reported once.
async function convertHome(ownerId: string, home: Home, run: ConversionRun): Promise<void> {
    const before = run.report.containers;
    for (const mount of home.drive.getMounts()) {
        try {
            await convertMount(home, mount, run);
        } catch (error) {
            run.report.skipped.push(
                `${ownerId} ${mount.id}: ${describeError(error)}, so the walk of this drive stopped`,
            );
        }
    }
    if (run.report.containers > before) run.report.homes++;
}

// Throws when a folder does not list, or when the drive's first container fails on its storage, such as an unreachable
// bucket: every other container there would wait out the same retries and deadlines.
async function convertMount(home: Home, mount: Mount, run: ConversionRun): Promise<void> {
    const root = await mount.getRootFolder();
    if (!root) return;
    let reached = false;
    const walk = async (folder: DrivePath, trail: string): Promise<void> => {
        for (const path of await mount.listFolderAll(folder.id)) {
            const place = `${trail}/${path.name}`;
            const label = `${path.ownerId} ${mount.id}${place}`;
            // The parts of a document in the trash are in the trash too, and a trashed path opens nothing.
            if (path.trashedAt && isDocumentType(path.type)) {
                run.report.skipped.push(`${label}: it is in the trash`);
                continue;
            }
            if (path.type === DRIVE_TYPE_CHAT || isCollabType(path.type)) {
                const changes: Changes = { rows: 0, cards: 0 };
                try {
                    await convertContainer(home, mount, path, label, run, changes);
                    reached = true;
                } catch (error) {
                    if (!reached && isStorageError(error)) throw error;
                    run.report.skipped.push(`${label}: ${describeError(error)}`);
                } finally {
                    // A container that failed halfway still counts what it wrote.
                    record(label, changes, run);
                }
            }
            await walk(path, place);
        }
    };
    await walk(root, '');
}

function record(label: string, { rows, cards }: Changes, run: ConversionRun): void {
    if (rows + cards === 0) return;
    run.report.containers++;
    run.report.rows += rows;
    run.report.cards += cards;
    console.log(`[eigen-is] ${run.dryRun ? 'would change' : 'changed'} ${label}: ${rows} rows, ${cards} cards`);
}

// A storage outage reaches here as a 503, or as the bucket's own error with a code no local failure has. The codes of a
// failure on this machine are the ones the backup tells apart the same way.
function isStorageError(error: unknown): boolean {
    if (error instanceof ApiError) return error.status === 503;
    const code = errnoOf(error);
    return code !== null && !/^(SQLITE_[A-Z]+|ENOSPC|EACCES|EDQUOT|EROFS|EIO|ENOENT)$/.test(code);
}

async function convertContainer(
    home: Home,
    mount: Mount,
    path: DrivePath,
    label: string,
    run: ConversionRun,
    changes: Changes,
): Promise<void> {
    const dbName = path.type === DRIVE_TYPE_CHAT ? CONTAINER_DATA_DB : CONTAINER_COMMENTS_DB;
    const db = await mount.getChildByName(path.id, dbName);
    if (!db) run.report.skipped.push(`${label}: it has no ${dbName}`);
    try {
        if (path.type === DRIVE_TYPE_CHAT) {
            if (db) changes.rows += await convertChat(mount, db.id, run);
        } else if (isCollabType(path.type)) {
            if (db) changes.rows += await convertCommentIndex(mount, db.id, run);
            changes.cards += await convertCards(home, mount, path, path.type, run);
        }
    } finally {
        // Each database closes now rather than after the idle minutes, so the run holds one container at a time. A
        // document's open reads its comments.db too, so that one closes after the document.
        if (db) await mount.closeDatabase(db.id);
    }
}

async function convertCards(
    home: Home,
    mount: Mount,
    path: DrivePath,
    type: DriveCollabType,
    run: ConversionRun,
): Promise<number> {
    const document = await home.drive.getCollabDocument(mount.id, path.id);
    const updates: [Y.Map<unknown>, Reference][] = [];
    try {
        const maps = [getItemMapRoot(document.doc, commentMapName(type))];
        if (type === DRIVE_TYPE_STICKIES) maps.push(getItemMapRoot(document.doc, 'columns'));
        for (const map of maps) {
            for (const item of map.values()) {
                const creator = item instanceof Y.Map ? item.get('creator') : undefined;
                if (!(item instanceof Y.Map) || typeof creator !== 'string') continue;
                const converted = await convertValue(creator, run);
                if (converted) updates.push([item, converted]);
            }
        }
        // One transaction, so a tab that has the document open when the API is back merges it as one edit.
        if (!run.dryRun && updates.length > 0) {
            document.doc.transact(() => {
                for (const [item, creator] of updates) item.set('creator', creator);
            });
        }
    } finally {
        await home.drive.closeCollabDocument(mount.id, path.id);
    }
    // The edit stamps the document's Modified time as a person's edit would, and this one is nobody's. Every stamp the
    // document makes has run by the time its close returns.
    if (!run.dryRun && updates.length > 0) await home.drive.touchUpdatedAt(mount.id, path.id, path.updatedAt);
    return updates.length;
}

async function convertChat(mount: Mount, dataDbId: string, run: ConversionRun): Promise<number> {
    return mount.withDatabase(CHAT_ROOM_DB_CONFIG, dataDbId, async ({ db }) => {
        const rows = db
            .select()
            .from(messages)
            .where(or(like(messages.author, '%@%'), like(messages.whisperTo, '%@%'), like(messages.content, '$%')))
            .all();
        const updates: (typeof messages.$inferSelect)[] = [];
        for (const row of rows) {
            const author = await convertValue(row.author, run);
            const whisperTo = row.whisperTo ? await convertValue(row.whisperTo, run) : null;
            // Only an emote's content names a person. A message's is prose, even one that reads like an emote.
            const emote = row.type === 'emote' ? builtInEmote(row.content) : null;
            const target = emote?.target ? await convertValue(emote.target, run) : null;
            if (!author && !whisperTo && !target) continue;
            if (author) row.author = author;
            if (whisperTo) row.whisperTo = whisperTo;
            if (emote && target) row.content = `$${emote.key}:${target}`;
            updates.push(row);
        }
        if (!run.dryRun && updates.length > 0) {
            db.transaction((tx) => {
                for (const { id, author, whisperTo, content } of updates) {
                    tx.update(messages).set({ author, whisperTo, content }).where(eq(messages.id, id)).run();
                }
            });
        }
        return updates.length;
    });
}

async function convertCommentIndex(mount: Mount, commentsDbId: string, run: ConversionRun): Promise<number> {
    return mount.withDatabase(COMMENT_INDEX_DB_CONFIG, commentsDbId, async ({ db }) => {
        const rows = db
            .select()
            .from(comments)
            .where(
                or(like(comments.assignee, '%@%'), like(comments.resolvedBy, '%@%'), like(comments.lastAuthor, '%@%')),
            )
            .all();
        const updates: (typeof comments.$inferSelect)[] = [];
        for (const row of rows) {
            const assignee = row.assignee ? await convertValue(row.assignee, run) : null;
            const resolvedBy = row.resolvedBy ? await convertValue(row.resolvedBy, run) : null;
            const lastAuthor = row.lastAuthor ? await convertValue(row.lastAuthor, run) : null;
            if (!assignee && !resolvedBy && !lastAuthor) continue;
            if (assignee) row.assignee = assignee;
            if (resolvedBy) row.resolvedBy = resolvedBy;
            if (lastAuthor) row.lastAuthor = lastAuthor;
            updates.push(row);
        }
        if (!run.dryRun && updates.length > 0) {
            db.transaction((tx) => {
                for (const { chatName, assignee, resolvedBy, lastAuthor } of updates) {
                    tx.update(comments)
                        .set({ assignee, resolvedBy, lastAuthor })
                        .where(eq(comments.chatName, chatName))
                        .run();
                }
            });
        }
        return updates.length;
    });
}

// The id of the member who holds the address now, or null when the value stays. Each value that stays and is no
// reference 0.5.0 writes is reported once, such as a guest's address or an emote's target typed as a name.
async function convertValue(value: string, run: ConversionRun): Promise<Reference | null> {
    const known = run.answers.get(value);
    if (known !== undefined) return known;
    let answer: Reference | null = null;
    const address = value.trim().toLowerCase();
    if (!value.includes('@')) {
        if (!parseReference(value)) run.report.left.set(value, 'not an address');
    } else if (!isMemberDomainAddress(address)) {
        const why = parseReference(address) ? 'an outside address, which names a guest' : 'not an address';
        run.report.left.set(value, why);
    } else {
        const user = await getUserByEmail(address);
        if (user && !isGuest(user)) answer = referenceOfUser(user);
        else run.report.left.set(value, 'an address on the mail domain that no member holds now');
    }
    run.answers.set(value, answer);
    return answer;
}
