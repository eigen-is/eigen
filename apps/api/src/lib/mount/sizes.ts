// The sizes of one mount: the bytes and the number of its files, and the size of each folder, which its
// paths row caches. A create or a move shifts the cached size of every folder above it by what it carries, any
// other write clears them, and the next read of a cleared folder computes it again and stores it. Mount calls
// these for its own writes and for Drive, such as for the quota, and trash clears sizes after its writes.

import type { MountInfo } from '@workspace/lib/types/mount';
import type { SQL } from 'drizzle-orm';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../core';
import type { Mount } from './mount';
import type * as schema from './schema';
import { paths } from './schema';

// Trashed files count, as their bytes are still stored. An aggregate answers exactly one row.
export async function getFileTotals(mount: Mount): Promise<Pick<MountInfo, 'totalSize' | 'fileCount'>> {
    const [totals] = await mount.db
        .select({ totalSize: sql<number>`COALESCE(SUM(${paths.size}), 0)`, fileCount: sql<number>`COUNT(*)` })
        .from(paths)
        .where(eq(paths.type, 'file'))
        .all();
    return totals;
}

export async function invalidateAncestorsOf(mount: Mount, pathId: string): Promise<void> {
    const row = await mount.db.select({ parentId: paths.parentId }).from(paths).where(eq(paths.id, pathId)).get();
    await mount.invalidateSizesFrom(row?.parentId ?? null);
}

// Clears the cached size of parentId and of every folder above it. Every caller has committed its
// change already, so a failure is logged and leaves a stale size instead of a 500.
export async function invalidateSizesFrom(mount: Mount, parentId: string | null): Promise<void> {
    if (!parentId) return;
    try {
        await mount.db.run(sql`${chainFrom(parentId)} UPDATE paths SET size = NULL WHERE id IN (SELECT id FROM chain)`);
    } catch (e) {
        console.error(`[Mount] Could not invalidate the folder sizes from ${parentId}:`, e);
    }
}

// Adds delta to the cached size of parentId and of every folder above it, for a writer that knows its delta, such
// as a create or a move. A cleared size stays cleared, and a null delta clears them all, as NULL plus anything is NULL.
export function shiftSizesFrom(tx: Tx<typeof schema>, parentId: string, delta: number | null): void {
    tx.run(sql`${chainFrom(parentId)} UPDATE paths SET size = size + ${delta} WHERE id IN (SELECT id FROM chain)`);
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

// The folder parentId and every folder above it, as the CTE `chain`.
function chainFrom(parentId: string): SQL {
    return sql`
        WITH RECURSIVE chain(id) AS (
            SELECT ${parentId} AS id
            UNION ALL
            SELECT p.parentId FROM paths p JOIN chain c ON p.id = c.id WHERE p.parentId IS NOT NULL
        )`;
}
