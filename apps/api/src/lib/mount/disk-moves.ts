// How an item's bytes move on a `local` mount, whose storage key is the name path, so a trash, restore, rename or
// move renames them on disk before it writes the row. The two share no transaction, so each move is listed in
// metadata.db first, and a mount that opens after a crash undoes the one cut short. Mount and its trash call these
// under the tree lock, and a create claims its key here too.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import { isGone } from '../core';
import { nameTakenError } from './helpers';
import type { Mount } from './mount';
import { trashStorageKey } from './names';
import { paths, pendingMoves } from './schema';

// Claims toKey, moves the item's bytes there and writes its row. Bytes at toKey alone count as the item's own, such as
// after a metadata.db put back from before the move, so then only the row is left to write.
export async function moveItem(
    mount: Mount,
    pathId: string,
    toParentId: string,
    toKey: string,
    writeRow: () => void,
): Promise<void> {
    const fromKey = await mount.getStorageKey(pathId);
    if (!onDisk(mount, fromKey) && (await keyOccupant(mount, toParentId, toKey)) === 'leftover') return writeRow();
    await claimDiskKey(mount, pathId, toParentId, toKey, fromKey);

    // The tree lock lets one move run at a time, so the list never holds more than this one.
    mount.db.transaction((tx) => {
        tx.delete(pendingMoves).run();
        tx.insert(pendingMoves).values({ pathId, toKey }).run();
    });
    try {
        await renameKey(mount, fromKey, toKey);
        mount.db.transaction((tx) => {
            writeRow();
            tx.delete(pendingMoves).run();
        });
    } catch (e) {
        await undoPendingMove(mount);
        throw e;
    }
}

// The row still has the old key, so bytes that are only at the new one go back. The move is forgotten even when the
// disk refuses, because another file can take the new key later, and a late undo would move that file's bytes.
export async function undoPendingMove(mount: Mount): Promise<void> {
    const move = mount.db.select().from(pendingMoves).get();
    if (!move) return;
    const fromKey = await mount.getStorageKey(move.pathId);
    // An old key the disk refuses is tried too, so its error says in the log where the bytes stand.
    if (!fs.existsSync(path.join(mount.dataDir, fromKey)) && onDisk(mount, move.toKey)) {
        await renameKey(mount, move.toKey, fromKey).catch((e: unknown) => {
            console.error(`[Mount] Could not move ${move.toKey} back to ${fromKey}:`, e);
        });
    }
    mount.db.delete(pendingMoves).run();
}

// The disk may fold a name the table check missed, such as ſ onto s, so a live sibling's bytes at key are a 409, and
// bytes no row owns go aside first, or the write would replace them and a mkdir adopt them. They stay in .trash/ for
// the operator, because they may hold versions or media that the item lacks.
export async function claimDiskKey(
    mount: Mount,
    pathId: string,
    parentId: string,
    key: string,
    fromKey?: string,
): Promise<void> {
    const occupant = await keyOccupant(mount, parentId, key, fromKey);
    const name = path.posix.basename(key);
    if (occupant === 'live') throw nameTakenError(name);
    if (occupant === 'leftover') {
        const aside = `${trashStorageKey(pathId, name)}.stale-${Date.now()}`;
        console.warn(`[Mount] ${key} belongs to no row; moved aside to ${aside}`);
        // A full disk can keep a failed move listed, and its undo would take what lands at this key next.
        mount.db.delete(pendingMoves).run();
        await renameKey(mount, key, aside);
    }
}

// What a disk rename onto key would replace. `live` is a sibling's bytes that the disk folds onto the key though no
// name in the table matches: both names lead to one inode.
async function keyOccupant(
    mount: Mount,
    parentId: string,
    key: string,
    fromKey?: string,
): Promise<'free' | 'source' | 'live' | 'leftover'> {
    const stat = (other: string) => fs.statSync(path.join(mount.dataDir, other), { throwIfNoEntry: false });
    const target = stat(key);
    if (!target) return 'free';
    const sameInode = (other: fs.Stats | undefined) => other?.ino === target.ino && other.dev === target.dev;
    if (fromKey !== undefined && sameInode(stat(fromKey))) return 'source';
    const parentKey = path.posix.dirname(key);
    const siblings = await mount.db
        .select({ file: paths.file })
        .from(paths)
        .where(and(eq(paths.parentId, parentId), isNull(paths.trashedAt)))
        .all();
    return siblings.some((s) => sameInode(stat(path.posix.join(parentKey, s.file)))) ? 'live' : 'leftover';
}

// A folder's key is a directory, which storage.exists() misses. A key it can't check counts as there, or a move
// would write only the row and leave the bytes behind.
function onDisk(mount: Mount, key: string): boolean {
    return !isGone(path.join(mount.dataDir, key));
}

async function renameKey(mount: Mount, fromKey: string, toKey: string): Promise<void> {
    if (!mount.storage.rename) throw new Error(`Mount '${mount.id}' has a storage that cannot rename`);
    await mount.storage.rename(fromKey, toKey);
}
