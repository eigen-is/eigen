// Converts the people that chat, comment and Stickies data from before Eigen 0.5.0 name by address, on eigen.is only:
// a message's author, a whisper's reader and an emote's person, a comment's assignee, resolver and last author, and
// the creator of a card or a Stickies column. A member's address becomes the id of whoever holds it now; any other
// value stays, and the report says why. It reaches each container through the home's own mounts, so a database
// migrates and syncs back as on any open, and a card changes by a Yjs update. The convert-eigen-is script runs it.

import { builtInEmote } from '@workspace/lib/chat/format-preview';
import { getItemMapRoot } from '@workspace/lib/collab/yjs-utils';
import { commentMapName } from '@workspace/lib/types/comments';
import type { DrivePath } from '@workspace/lib/types/drive';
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
import type { Home } from '../../lib/home';
import { evictHome, openHome } from '../../lib/home/get-home';
import type { Mount } from '../../lib/mount';
import { CONTAINER_COMMENTS_DB, CONTAINER_DATA_DB } from '../../lib/mount/container-dbs';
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
        await home.withHomeHeld(() => convertHome(home, run));
        run.report.walked++;
    } catch (error) {
        run.report.skipped.push(`${ownerId}: ${describeError(error)}`);
    } finally {
        await evictHome(ownerId);
    }
}

// Every container in the home's drives, the threads inside documents included. One that fails is reported, and the
// walk goes on, so a run again converts only what is left.
async function convertHome(home: Home, run: ConversionRun): Promise<void> {
    let changed = false;
    for (const mount of home.drive.getMounts()) {
        const root = await mount.getRootFolder();
        if (!root) continue;
        const walk = async (folder: DrivePath, trail: string): Promise<void> => {
            for (const path of await mount.listFolderAll(folder.id)) {
                const place = `${trail}/${path.name}`;
                const label = `${path.ownerId} ${mount.id}${place}`;
                // The parts of a document in the trash are in the trash too, and a trashed path opens nothing.
                if (path.trashedAt && isDocumentType(path.type)) {
                    run.report.skipped.push(`${label}: it is in the trash`);
                    continue;
                }
                try {
                    const { rows, cards } = await convertContainer(home, mount, path, label, run);
                    if (rows + cards > 0) {
                        changed = true;
                        run.report.containers++;
                        run.report.rows += rows;
                        run.report.cards += cards;
                        const verb = run.dryRun ? 'would change' : 'changed';
                        console.log(`[eigen-is] ${verb} ${label}: ${rows} rows, ${cards} cards`);
                    }
                } catch (error) {
                    run.report.skipped.push(`${label}: ${describeError(error)}`);
                }
                await walk(path, place);
            }
        };
        await walk(root, '');
    }
    if (changed) run.report.homes++;
}

async function convertContainer(
    home: Home,
    mount: Mount,
    path: DrivePath,
    label: string,
    run: ConversionRun,
): Promise<Changes> {
    if (path.type === DRIVE_TYPE_CHAT) return { rows: await convertChat(mount, path, label, run), cards: 0 };
    if (!isCollabType(path.type)) return { rows: 0, cards: 0 };
    const rows = await convertCommentIndex(mount, path, label, run);
    const document = await home.drive.getCollabDocument(mount.id, path.id);
    try {
        const maps = [getItemMapRoot(document.doc, commentMapName(path.type))];
        if (path.type === DRIVE_TYPE_STICKIES) maps.push(getItemMapRoot(document.doc, 'columns'));
        const updates: [Y.Map<unknown>, Reference][] = [];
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
        return { rows, cards: updates.length };
    } finally {
        await home.drive.closeCollabDocument(mount.id, path.id);
    }
}

async function convertChat(mount: Mount, chat: DrivePath, label: string, run: ConversionRun): Promise<number> {
    const dataDb = await mount.getChildByName(chat.id, CONTAINER_DATA_DB);
    if (!dataDb) {
        run.report.skipped.push(`${label}: it has no data.db`);
        return 0;
    }
    return mount.withDatabase(CHAT_ROOM_DB_CONFIG, dataDb.id, async ({ db }) => {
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
            updates.push({
                ...row,
                author: author ?? row.author,
                whisperTo: whisperTo ?? row.whisperTo,
                content: emote && target ? `$${emote.key}:${target}` : row.content,
            });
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

async function convertCommentIndex(mount: Mount, doc: DrivePath, label: string, run: ConversionRun): Promise<number> {
    const commentsDb = await mount.getChildByName(doc.id, CONTAINER_COMMENTS_DB);
    if (!commentsDb) {
        run.report.skipped.push(`${label}: it has no comments.db`);
        return 0;
    }
    return mount.withDatabase(COMMENT_INDEX_DB_CONFIG, commentsDb.id, async ({ db }) => {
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
            updates.push({
                ...row,
                assignee: assignee ?? row.assignee,
                resolvedBy: resolvedBy ?? row.resolvedBy,
                lastAuthor: lastAuthor ?? row.lastAuthor,
            });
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
