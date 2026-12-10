// Trash for one mount: a trashed item stays a row in the paths table, marked trashed and moved under
// the mount root, and on `local` its bytes move into data/.trash/. Mount calls these for Drive, such as
// a trash, a restore, a permanent delete and the purge of expired trash at mount open.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DrivePath } from '@workspace/lib/types/drive';
import { desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Tx } from '../core';
import { ApiError } from '../core';
import { folderIn, withFreeName } from '../drive/naming';
import {
    claimDiskKey,
    descendantIds,
    moveAside,
    nameTakenError,
    renameTarget,
    renameThenWriteRow,
    rethrowPathWriteError,
} from './helpers';
import type { Mount, RemovedFile } from './mount';
import { trashStorageKey } from './names';
import type * as schema from './schema';
import { paths } from './schema';
import { shiftSizesAround } from './sizes';

export async function trashPath(mount: Mount, pathId: string): Promise<DrivePath> {
    const root = await mount.getRootFolder();
    if (pathId === root.id) throw new ApiError(400, 'Cannot trash root folder');

    return mount.withPathLock(pathId, () =>
        mount.withTreeExclusive(async () => {
            // Read under the lock, so a second trash of one item finds it in trash.
            const item = await mount.getActivePath(pathId);

            // Not updatePath(), which checks the name against live siblings and renames storage. A trash wants
            // neither. Off `local` a move takes no lock, so trashedFrom takes the parentId the row has at this write.
            const now = new Date();
            const writeRow = async (file?: string): Promise<void> => {
                mount.db.transaction((tx) =>
                    shiftSizesAround(tx, pathId, () =>
                        tx
                            .update(paths)
                            .set({
                                trashedAt: now,
                                trashedFrom: sql`${paths.parentId}`,
                                parentId: root.id,
                                ...(file !== undefined && { file }),
                                updatedAt: now,
                            })
                            .where(eq(paths.id, pathId))
                            .run(),
                    ),
                );
            };

            if (mount.isPathBased && mount.storage.rename) {
                const rename = mount.storage.rename.bind(mount.storage);
                const trashKey = trashStorageKey(pathId, item.name);
                const oldKey = await mount.getStorageKey(pathId);
                // Bytes at the trash key alone are this item's, left by a crash or a failed move-back, so this finishes
                // that trash.
                const atTrashKey = onDisk(mount, trashKey);
                if (atTrashKey && !onDisk(mount, oldKey)) {
                    await writeRow(trashKey);
                } else {
                    if (atTrashKey) await moveAside(rename, trashKey, trashKey);
                    await renameThenWriteRow(rename, oldKey, trashKey, () => writeRow(trashKey));
                }
            } else {
                await writeRow();
            }

            if (item.type !== 'file') {
                trashDescendants(mount, pathId, now);
            }

            // getPath, not getActivePath: the row this returns is the trashed one.
            const updated = await mount.getPath(pathId);
            if (!updated) throw new ApiError(404, 'Path not found');
            return updated;
        }),
    );
}

export async function listTrash(mount: Mount): Promise<DrivePath[]> {
    const results = await mount.db
        .select()
        .from(paths)
        .where(isNotNull(paths.trashedFrom))
        .orderBy(desc(paths.trashedAt))
        .all();

    return results.map((r) => mount.toDrivePath(r));
}

// trashedFrom stays on the server and is not part of DrivePath. A permanent delete needs it to notify
// the watchers of the folder the item left.
export async function getTrashedFrom(mount: Mount, pathId: string): Promise<string | null> {
    const row = await mount.db.select({ trashedFrom: paths.trashedFrom }).from(paths).where(eq(paths.id, pathId)).get();
    return row?.trashedFrom ?? null;
}

export async function restorePath(mount: Mount, pathId: string): Promise<DrivePath> {
    const root = await mount.getRootFolder();

    return mount.withPathLock(pathId, () =>
        mount.withTreeExclusive(async () => {
            // Read under the lock. A trash of the original folder while this waited would otherwise restore
            // into it. On `local` a create since an earlier name check owns the key that a rename replaces.
            const row = await mount.db.select().from(paths).where(eq(paths.id, pathId)).get();
            if (!row) throw new ApiError(404, 'Path not found');
            if (!row.trashedFrom) throw new ApiError(400, 'Item is not in trash');

            // Back only where a move could put it, else to the root, except a part of a document, which never leaves
            // it. A 404 means the folder is gone or in the trash.
            const trashedFrom = row.trashedFrom;
            let targetParentId = trashedFrom;
            const refusal = mount.db.transaction((tx) => mount.targetFolderErrorInTx(tx, pathId, trashedFrom));
            if (refusal && !row.inDocument) targetParentId = root.id;
            else if (refusal?.status === 404) throw new ApiError(409, 'Restore the document first');
            else if (refusal) throw refusal;

            const now = new Date();
            await withFreeName(folderIn(mount, targetParentId), row.name, async (restoreName) => {
                // Off `local` no lock keeps a trash of the target folder out, so the check shares the
                // transaction of the row write.
                const writeRow = async (): Promise<void> => {
                    try {
                        mount.db.transaction((tx) => {
                            const error = mount.targetFolderErrorInTx(tx, pathId, targetParentId);
                            if (error) throw error;
                            shiftSizesAround(tx, pathId, () =>
                                tx
                                    .update(paths)
                                    .set({
                                        parentId: targetParentId,
                                        trashedAt: null,
                                        trashedFrom: null,
                                        name: restoreName,
                                        ...(mount.isPathBased && { file: restoreName }),
                                        updatedAt: now,
                                    })
                                    .where(eq(paths.id, pathId))
                                    .run(),
                            );
                        });
                    } catch (e) {
                        rethrowPathWriteError(e, restoreName);
                    }
                };

                if (mount.isPathBased && mount.storage.rename) {
                    const rename = mount.storage.rename.bind(mount.storage);
                    const targetKey = await mount.resolveWriteKey(targetParentId, restoreName);
                    const currentKey = await mount.getStorageKey(pathId);
                    // The mirror of trash: bytes at the target alone are this item's, left by a restore whose row write
                    // was lost.
                    if (!onDisk(mount, currentKey) && onDisk(mount, targetKey)) {
                        if ((await renameTarget(mount, targetParentId, targetKey)) === 'live') {
                            throw nameTakenError(restoreName);
                        }
                        await writeRow();
                    } else {
                        await claimDiskKey(mount, rename, pathId, targetParentId, targetKey, currentKey);
                        await renameThenWriteRow(rename, currentKey, targetKey, writeRow);
                    }
                } else {
                    await writeRow();
                }
            });

            if (row.type !== 'file') {
                restoreDescendants(mount, pathId, now);
            }

            // The reindex skips trashed rows, so rows that went to trash with contentDirty set wait for this kick.
            mount.reindexQueue?.kick();

            return mount.getActivePath(pathId);
        }),
    );
}

// On `local` a key is a path under data/. A folder's key is a directory, which storage.exists() misses.
function onDisk(mount: Mount, key: string): boolean {
    return fs.existsSync(path.join(mount.dataDir, key));
}

// sql.raw writes a bare column name. An interpolated ${paths.trashedAt} comes out table-qualified, which a SET
// clause refuses.
function trashDescendants(mount: Mount, parentId: string, now: Date): void {
    const epoch = Math.floor(now.getTime() / 1000);
    mount.db.run(sql`
        UPDATE ${paths}
        SET ${sql.raw('trashedAt')} = ${epoch}, ${sql.raw('updatedAt')} = ${epoch}
        WHERE id IN (${descendantIds(parentId)}) AND ${paths.trashedAt} IS NULL
    `);
}

// A descendant the user trashed on its own has its own trashedFrom, and stays in trash.
function restoreDescendants(mount: Mount, parentId: string, now: Date): void {
    const epoch = Math.floor(now.getTime() / 1000);
    mount.db.run(sql`
        UPDATE ${paths}
        SET ${sql.raw('trashedAt')} = NULL, ${sql.raw('updatedAt')} = ${epoch}
        WHERE id IN (${descendantIds(parentId)})
        AND ${paths.trashedAt} IS NOT NULL
        AND ${paths.trashedFrom} IS NULL
    `);
}

export async function purgeTrash(mount: Mount, maxAgeDays: number): Promise<void> {
    const cutoffEpoch = Math.floor((Date.now() - maxAgeDays * 24 * 60 * 60 * 1000) / 1000);
    const expired = await mount.db
        .select({ id: paths.id })
        .from(paths)
        .where(sql`${paths.trashedFrom} IS NOT NULL AND ${paths.trashedAt} < ${cutoffEpoch}`)
        .all();
    for (const row of expired) {
        // A mount close aborts its downloads and then waits for this loop, so the loop stops here.
        if (mount.downloads.signal.aborted) return;
        await mount.removeObjects((await permanentlyDeleteFromTrash(mount, row.id)) ?? []);
    }
}

// Runs under the item's path lock, which trash and restore take too, and reads the row inside it. So a restore that
// got the lock first is never undone. It answers the files whose objects are the caller's to remove, or null when the
// item is gone or not in trash.
export async function permanentlyDeleteFromTrash(mount: Mount, pathId: string): Promise<RemovedFile[] | null> {
    return mount.withPathLock(pathId, async () => {
        const row = await mount.db.select({ trashedAt: paths.trashedAt }).from(paths).where(eq(paths.id, pathId)).get();
        if (!row?.trashedAt) return null;
        return mount.deleteRows(pathId);
    });
}

// Read before a folder's delete, so the watchers of what it takes with it can be told.
export async function listTrashRootsInside(mount: Mount, folderId: string): Promise<DrivePath[]> {
    return mount.db.transaction((tx) => trashRootsInsideInTx(tx, folderId)).map((row) => mount.toDrivePath(row));
}

// The parts of a document trashed on their own from inside a folder, and from inside those in turn, which its delete
// for good takes along: a part cannot outlive its document. A plain item stays in the trash and restores to the root.
export function trashRootsInsideInTx(tx: Tx<typeof schema>, folderId: string): (typeof paths.$inferSelect)[] {
    const found: (typeof paths.$inferSelect)[] = [];
    const collect = (id: string): void => {
        const rows = tx
            .select()
            .from(paths)
            .where(
                sql`${paths.inDocument} AND (${paths.trashedFrom} = ${id} OR ${paths.trashedFrom} IN (${descendantIds(id)}))`,
            )
            .all();
        for (const row of rows) {
            found.push(row);
            collect(row.id);
        }
    };
    collect(folderId);
    return found;
}
