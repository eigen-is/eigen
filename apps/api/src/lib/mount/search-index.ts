// Drive search over a mount's metadata.db: the names of its paths, and the text of each file's body in a content index
// beside them. The hits of several mounts or homes are merged here too, so every list has one order. The content
// reindex queue finds the paths whose body changed through the dirty mark set here, and writes each new body back.
// Mount reaches these functions for its search and reindex work, and a synced data.db marks its document as changed.

import type { DrivePath } from '@workspace/lib/types/drive';
import { exactNameMatch } from '@workspace/lib/types/search';
import { eq, inArray, sql } from 'drizzle-orm';
import { sanitizeFtsQuery } from '../core';
import { CONTAINER_DATA_DB } from './container-dbs';
import type { Mount } from './mount';
import { paths } from './schema';

// How a file matched, the best first: its whole name, its name without the extension, a part of its name, only its text.
const FILE_MATCHES = ['exact', 'exact-stem', 'name', 'body'] as const;
type FileMatch = (typeof FILE_MATCHES)[number];

export type FileHit = { path: DrivePath; match: FileMatch };

function byMatch(a: FileMatch, b: FileMatch): number {
    return FILE_MATCHES.indexOf(a) - FILE_MATCHES.indexOf(b);
}

export function upsertPathContent(mount: Mount, pathId: string, body: string): void {
    mount.db.run(sql`
        INSERT INTO path_content (pathId, body) VALUES (${pathId}, ${body})
        ON CONFLICT(pathId) DO UPDATE SET body = excluded.body
    `);
}

export function clearPathContent(mount: Mount, pathId: string): void {
    mount.db.run(sql`DELETE FROM path_content WHERE pathId = ${pathId}`);
}

// The paths whose body changed and is due again: never indexed, or last indexed at least the cap ago. Only a real
// write of a body sets the dirty mark, so this is the list of work. The limit keeps one pass of the queue small.
export function getContentDirtyPaths(mount: Mount, reindexCapSeconds: number, limit: number): DrivePath[] {
    const dirty = mount.db.all<{ id: string }>(sql`
        SELECT id FROM paths
        WHERE contentDirty = 1
          AND trashedAt IS NULL
          AND (contentIndexedAt IS NULL OR contentIndexedAt <= (unixepoch() - ${reindexCapSeconds}))
        LIMIT ${limit}
    `);
    if (dirty.length === 0) return [];
    const ids = dirty.map((r) => r.id);
    const rows = mount.db.select().from(paths).where(inArray(paths.id, ids)).all();
    return rows.map((r) => mount.toDrivePath(r));
}

// When the first changed path that is not due yet becomes due, in epoch ms, or null when nothing changed. A path
// never indexed is due at once, so a path marked during a pass is never left behind.
export function earliestPendingReindexAt(mount: Mount, reindexCapSeconds: number): number | null {
    const row = mount.db.all<{ dueSec: number | null }>(sql`
        SELECT MIN(CASE WHEN contentIndexedAt IS NULL THEN 0 ELSE contentIndexedAt + ${reindexCapSeconds} END) AS dueSec
        FROM paths
        WHERE contentDirty = 1 AND trashedAt IS NULL
    `);
    const dueSec = row[0]?.dueSec;
    return dueSec == null ? null : dueSec * 1000;
}

export function markContentDirty(mount: Mount, pathId: string): void {
    mount.db.update(paths).set({ contentDirty: 1 }).where(eq(paths.id, pathId)).run();
}

export function clearContentDirty(mount: Mount, pathId: string): void {
    mount.db.update(paths).set({ contentDirty: 0 }).where(eq(paths.id, pathId)).run();
}

export function markContentIndexed(mount: Mount, pathId: string): void {
    mount.db.update(paths).set({ contentIndexedAt: new Date() }).where(eq(paths.id, pathId)).run();
}

export function searchPaths(mount: Mount, opts: { q: string; limit: number }): FileHit[] {
    const words = sanitizeFtsQuery(opts.q);
    if (!words) return [];

    const named = mount.db.all<{ id: string; name: string }>(sql`
        SELECT p.id AS id, p.name AS name
        FROM paths_fts
        JOIN paths p ON p.rowid = paths_fts.rowid
        WHERE paths_fts MATCH ${words}
          AND p.trashedAt IS NULL
          AND p.parentId IS NOT NULL
          AND p.inDocument = 0
        ORDER BY p.updatedAt DESC, p.id DESC
    `);
    const matches = new Map(
        named.map((row): [string, FileMatch] => [row.id, exactNameMatch(row.name, opts.q) ?? 'name']),
    );
    const names = [...matches].sort(([, a], [, b]) => byMatch(a, b)).map(([id]) => id);

    // bm25 picks the bodies, so a file that is all about the word isn't lost to newer ones that mention it once.
    const bodies = mount.db.all<{ id: string }>(sql`
        SELECT p.id AS id
        FROM paths_content_fts
        JOIN path_content pc ON pc.rowid = paths_content_fts.rowid
        JOIN paths p ON p.id = pc.pathId
        WHERE paths_content_fts MATCH ${words}
          AND p.trashedAt IS NULL
          AND p.parentId IS NOT NULL
          AND p.inDocument = 0
        ORDER BY bm25(paths_content_fts), p.updatedAt DESC, p.id DESC
        LIMIT ${opts.limit}
    `);

    const ids = [...new Set([...names, ...bodies.map((row) => row.id)])].slice(0, opts.limit);

    // The rows are read again through Drizzle, so the timestamps come back as Date.
    const rows = mount.db.select().from(paths).where(inArray(paths.id, ids)).all();
    const hits = rows.map((row) => ({ path: mount.toDrivePath(row), match: matches.get(row.id) ?? 'body' }));
    return mergeHits(hits, opts.limit);
}

// The hits of several searches as one list, such as those of every mount: by match, then the newest first.
export function mergeHits(hits: readonly FileHit[], limit: number): FileHit[] {
    return hits
        .toSorted((a, b) => byMatch(a.match, b.match) || b.path.updatedAt.getTime() - a.path.updatedAt.getTime())
        .slice(0, limit);
}

// A document's data.db just synced, so its text is read again, and another database in it marks nothing. Only the
// dirty mark changes, never the name or updatedAt, so the name index is left alone.
export async function markContainerContentDirty(mount: Mount, dataDbPathId: string): Promise<void> {
    const dataDb = await mount.getPath(dataDbPathId);
    if (dataDb?.name !== CONTAINER_DATA_DB || !dataDb.parentId) return;
    mount.markContentDirty(dataDb.parentId);
}
