// The sizes of one mount: the bytes and the number of its files, and the size of each folder, which its
// paths row caches. A write that changes a row's size, its folder or whether it is live shifts the cached
// size of every folder above the row in its own transaction, and a read of a folder with no cached size
// computes it and stores it. Mount and its siblings call these for their writes, such as a move or a
// trash, and Mount seeds the total its quota reads from the sum here.

import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../core';
import type { Mount } from './mount';
import type * as schema from './schema';
import { paths } from './schema';

// Trashed files count, as their bytes are still stored. An aggregate answers exactly one row.
export function sumFileSizes(mount: Mount): number {
    const [{ total }] = mount.db
        .select({ total: sql<number>`COALESCE(SUM(${paths.size}), 0)` })
        .from(paths)
        .where(eq(paths.type, 'file'))
        .all();
    return total;
}

export function countFiles(mount: Mount): number {
    const [{ count }] = mount.db
        .select({ count: sql<number>`COUNT(*)` })
        .from(paths)
        .where(eq(paths.type, 'file'))
        .all();
    return count;
}

// Runs a write that changes the size of pathId's row, its folder or whether it is live. The size comes off every
// folder above the row before the write and goes onto every folder above it after, both read inside the transaction.
export function shiftSizesAround<T>(tx: Tx<typeof schema>, pathId: string, write: () => T): T {
    shiftSizesAbove(tx, pathId, -1);
    const written = write();
    shiftSizesAbove(tx, pathId, 1);
    return written;
}

// A file's row takes the size of its new bytes, such as after an overwrite or a document's sync. It answers the
// row it wrote, and nothing once the row is gone.
export function setFileSize(
    mount: Mount,
    pathId: string,
    values: { size: number; hash?: string | null; contentDirty?: number },
): typeof paths.$inferSelect | undefined {
    const committed = mount.db.transaction((tx) => {
        const before = tx.select({ size: paths.size }).from(paths).where(eq(paths.id, pathId)).get();
        const row = shiftSizesAround(tx, pathId, () =>
            tx
                .update(paths)
                .set({ ...values, updatedAt: new Date() })
                .where(eq(paths.id, pathId))
                .returning()
                .get(),
        );
        return row && { row, grown: values.size - (before?.size ?? 0) };
    });
    if (committed) mount.addToTotalSize(committed.grown);
    return committed?.row;
}

export function computeFolderSizeInTx(tx: Tx<typeof schema>, folderId: string): number {
    const row = tx.select({ size: paths.size }).from(paths).where(eq(paths.id, folderId)).get();
    if (!row) return 0;
    if (row.size !== null) return row.size;

    // A trashed item moves to the root but keeps its trashedFrom, so it does not count there. The
    // items trashed along with it stay in its subtree and count toward its own size, as in Google Drive.
    const children = tx
        .select({ id: paths.id, size: paths.size, type: paths.type })
        .from(paths)
        .where(and(eq(paths.parentId, folderId), isNull(paths.trashedFrom)))
        .all();

    let total = 0;
    for (const child of children) {
        total += child.size ?? (child.type === 'file' ? 0 : computeFolderSizeInTx(tx, child.id));
    }

    tx.update(paths).set({ size: total }).where(eq(paths.id, folderId)).run();
    return total;
}

// A trash root counts in no folder, so the walk up ends at one. A folder with no cached size clears every folder
// above it, as NULL plus anything is NULL, and a cleared size stays cleared.
function shiftSizesAbove(tx: Tx<typeof schema>, pathId: string, sign: 1 | -1): void {
    tx.run(sql`
        WITH RECURSIVE above(id) AS (
            SELECT parentId FROM paths WHERE id = ${pathId} AND trashedFrom IS NULL
            UNION
            SELECT p.parentId FROM paths p JOIN above a ON p.id = a.id WHERE p.trashedFrom IS NULL
        )
        UPDATE paths SET size = size + ${sign} * (SELECT size FROM paths WHERE id = ${pathId})
        WHERE id IN (SELECT id FROM above)`);
}
