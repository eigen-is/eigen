// Small pieces that Mount and the code around it share, such as the SQL that finds a path's ancestors,
// the errors of a paths write, the claim of a `local` disk key, and how a mount's settings, config and
// storage backend are built. Some of them work on a mount that no Home has open, such as for a backup or for
// sizing a home from its files.

import { Database } from 'bun:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { MountConfig, MountSettings } from '@workspace/lib/types';
import { EIGEN_DOC_TYPES } from '@workspace/lib/types/drive';
import { mapStorageType } from '@workspace/lib/types/settings';
import type { SQL } from 'drizzle-orm';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { PATHS } from '../config/paths';
import { getS3Config, getServerSettings } from '../config/server-settings';
import type { Tx } from '../core';
import { ApiError } from '../core';
import type { StorageBackend } from '../storage';
import { LocalStorage, S3Storage } from '../storage';
import type { Mount } from './mount';
import { trashStorageKey } from './names';
import type * as schema from './schema';
import { paths } from './schema';

// Sets inDocument on the path from its parent, and when that changed, on everything below it. A write that gives a row
// its parent, such as a create, a move, a trash or a restore, runs it in its transaction. A row that stays where it was
// inside or outside a document stops at the first SELECT, so it costs nothing for the rows below.
export function setInDocumentInTx(tx: Tx<typeof schema>, pathId: string): void {
    const documentTypes = sql.join(
        EIGEN_DOC_TYPES.map((t) => sql`${t}`),
        sql`, `,
    );
    tx.run(sql`
        WITH RECURSIVE tree(id, type, inside) AS (
            SELECT p.id, p.type, parent.type IN (${documentTypes}) OR parent.inDocument
            FROM paths p JOIN paths parent ON parent.id = p.parentId
            WHERE p.id = ${pathId} AND p.inDocument IS NOT (parent.type IN (${documentTypes}) OR parent.inDocument)
            UNION ALL
            SELECT child.id, child.type, tree.type IN (${documentTypes}) OR tree.inside
            FROM paths child JOIN tree ON child.parentId = tree.id
        )
        UPDATE paths SET inDocument = tree.inside FROM tree WHERE paths.id = tree.id
    `);
}

// Each of `pathIds` and every folder above it, up to the mount root. A query adds it as `id IN (…)`, so
// one query reads whole chains, such as for a breadcrumb.
export function ancestorIds(...pathIds: string[]): SQL {
    return sql`
        WITH RECURSIVE ancestors AS (
            SELECT id, parentId FROM paths WHERE id IN (${sql.join(
                pathIds.map((id) => sql`${id}`),
                sql`, `,
            )})
            UNION
            SELECT p.id, p.parentId FROM paths p JOIN ancestors a ON p.id = a.parentId
        )
        SELECT id FROM ancestors
    `;
}

// Every path below parentId, trashed or not. A query adds it as `id IN (…)`, so
// one statement reaches a whole subtree, and SQLite's cap on a statement's variables never applies.
export function descendantIds(parentId: string): SQL {
    return sql`
        WITH RECURSIVE descendants AS (
            SELECT id FROM paths WHERE parentId = ${parentId}
            UNION ALL
            SELECT p.id FROM paths p JOIN descendants d ON p.parentId = d.id
        )
        SELECT id FROM descendants
    `;
}

// The 409 of a create, rename, move or restore whose name a live sibling has already.
export function nameTakenError(name: string): ApiError {
    return new ApiError(409, `A file or folder named "${name}" already exists in this directory`);
}

// What a write to a paths row throws when it raced another write. The unique index on the parent and
// the lower-case name of live rows refuses a second sibling of one name. That is the same 409 that
// assertUniqueName gives. The check matches the index by name, so a clash on the id stays a real error.
// The foreign key on parentId refuses a row under a folder that was deleted meanwhile, and that is a 404.
export function rethrowPathWriteError(e: unknown, name: string): never {
    if (e instanceof Error && e.message.includes(`index 'idx_paths_unique_active_name'`)) {
        throw nameTakenError(name);
    }
    if (e instanceof Error && e.message.includes('FOREIGN KEY constraint failed')) {
        throw new ApiError(404, 'Folder not found');
    }
    throw e;
}

// What a `local` disk rename onto targetKey would replace. `live` is a sibling's bytes that the disk folds onto the
// target though no name in the table matches: both names lead to one inode.
export async function renameTarget(
    mount: Mount,
    parentId: string,
    targetKey: string,
    sourceKey?: string,
): Promise<'free' | 'source' | 'live' | 'leftover'> {
    const stat = (key: string) => fs.statSync(path.join(mount.dataDir, key), { throwIfNoEntry: false });
    const target = stat(targetKey);
    if (!target) return 'free';
    const sameInode = (other: fs.Stats | undefined) => other?.ino === target.ino && other.dev === target.dev;
    if (sourceKey !== undefined && sameInode(stat(sourceKey))) return 'source';
    const parentKey = path.posix.dirname(targetKey);
    const siblings = await mount.db
        .select({ file: paths.file })
        .from(paths)
        .where(and(eq(paths.parentId, parentId), isNull(paths.trashedAt)))
        .all();
    return siblings.some((s) => sameInode(stat(path.posix.join(parentKey, s.file)))) ? 'live' : 'leftover';
}

// Moves aside bytes that no row owns. They stay in .trash/ for the operator instead of being deleted,
// because they may hold versions or media that the item lacks.
export async function moveAside(
    rename: (oldKey: string, newKey: string) => Promise<void>,
    key: string,
    asideBase: string,
): Promise<void> {
    const aside = `${asideBase}.stale-${Date.now()}`;
    console.warn(`[Mount] ${key} belongs to no row; moved aside to ${aside}`);
    await rename(key, aside);
}

// Readies key for a `local` write, or for the rename of item `id` from sourceKey onto it. The disk may fold a name the
// table check missed, such as ſ onto s, so a live sibling's bytes there are a 409, and bytes a crash left there go
// aside first, or the write would replace them and a mkdir adopt them.
export async function claimDiskKey(
    mount: Mount,
    rename: (oldKey: string, newKey: string) => Promise<void>,
    id: string,
    parentId: string,
    key: string,
    sourceKey?: string,
): Promise<void> {
    const occupant = await renameTarget(mount, parentId, key, sourceKey);
    const name = path.posix.basename(key);
    if (occupant === 'live') throw nameTakenError(name);
    if (occupant === 'leftover') await moveAside(rename, key, trashStorageKey(id, name));
}

// A rename, move, trash or restore on `local` moves the bytes first and then writes the row. A disk rename
// that throws leaves both as they were, and a row write that throws moves the bytes back. A crash or a
// failed move-back still leaves them apart. The next trash or restore then goes by what is on disk.
export async function renameThenWriteRow(
    rename: (oldKey: string, newKey: string) => Promise<void>,
    fromKey: string,
    toKey: string,
    writeRow: () => Promise<void>,
): Promise<void> {
    await rename(fromKey, toKey);
    try {
        await writeRow();
    } catch (e) {
        await rename(toKey, fromKey).catch((undo: unknown) => {
            console.error(`[Mount] Could not move ${toKey} back to ${fromKey} after a failed row write:`, undo);
        });
        throw e;
    }
}

// A document's working copy must be a real SQLite database. The 16-byte header is the cheapest proof,
// and an empty or partial download fails it. An open refuses such a file, so it never starts an empty
// document and uploads it over good stored bytes. The upload queue refuses to upload one for the same
// reason.
export function isSqliteFile(filePath: string): boolean {
    let fd: number | null = null;
    try {
        fd = fs.openSync(filePath, 'r');
        const header = Buffer.alloc(16);
        const read = fs.readSync(fd, header, 0, 16, 0);
        // SQLite magic: the 15 ASCII bytes "SQLite format 3" followed by a NUL terminator.
        return read === 16 && header.toString('latin1', 0, 15) === 'SQLite format 3' && header[15] === 0;
    } catch {
        return false;
    } finally {
        if (fd !== null) fs.closeSync(fd);
    }
}

// The sum a Mount seeds its total size from, read from the file, so a home is sized without opening it. The open is
// read-write because a read-only open of a WAL database nobody holds fails for want of its -shm file.
export function readMountTotalSize(metadataPath: string): number {
    if (!fs.existsSync(metadataPath)) return 0;
    const db = new Database(metadataPath, { readwrite: true, create: false });
    try {
        db.run('PRAGMA busy_timeout = 5000;');
        const row = db
            .query<{ total: number }, []>("SELECT COALESCE(SUM(size), 0) AS total FROM paths WHERE type = 'file'")
            .get();
        return row?.total ?? 0;
    } finally {
        db.close();
    }
}

// After an unclean shutdown, the temp file left behind is the live working copy. It should hold the
// stored database and maybe some writes that never synced, never a fraction of it. So a temp that is no
// SQLite file, or that is far smaller than the last stored size, is refused. Its bytes are empty or
// corrupt, and adopting them would upload them over the good object. The -wal file counts toward the
// size, because a crash leaves every write since the last checkpoint only there.
const RECOVERY_COLLAPSE_FLOOR_BYTES = 64 * 1024;
const RECOVERY_COLLAPSE_RATIO = 0.5;
export function isViableRecoveryTemp(tempPath: string, knownSize: number): boolean {
    if (!isSqliteFile(tempPath)) return false;
    const tempSize =
        fs.statSync(tempPath).size + (fs.statSync(`${tempPath}-wal`, { throwIfNoEntry: false })?.size ?? 0);
    return !(knownSize >= RECOVERY_COLLAPSE_FLOOR_BYTES && tempSize < knownSize * RECOVERY_COLLAPSE_RATIO);
}

const DEFAULT_MOUNT_NAME = 'My Drive';
// A user's own drive. Its id is also the name of its folder under the home.
export const DEFAULT_MOUNT_ID = PATHS.DRIVE.DEFAULT_MOUNT;

export function createDefaultMountConfig(): MountConfig {
    return { id: DEFAULT_MOUNT_ID, name: DEFAULT_MOUNT_NAME, storageType: 'local', isDefault: true };
}

// The settings a new mount starts with, taken from the server defaults, such as a user's first drive
// or a team's new one. They are saved with the mount, so a later change to the defaults leaves it as it is.
export function newMountSettings(): MountSettings {
    const serverSettings = getServerSettings();
    return {
        storageType: mapStorageType(serverSettings.defaults.mount.storageType),
        maxSizeMB: serverSettings.quotas.defaultMountMaxSizeMB,
        enabled: true,
    };
}

export function createMountConfig(id: string, settings: Omit<MountSettings, 'enabled'>): MountConfig {
    return {
        id,
        name: settings.name ?? (id === DEFAULT_MOUNT_ID ? DEFAULT_MOUNT_NAME : id),
        storageType: settings.storageType,
        isDefault: id === DEFAULT_MOUNT_ID,
        maxSizeMB: settings.maxSizeMB,
        s3Config: settings.s3Config ?? (settings.storageType === 's3' ? getS3Config() : undefined),
    };
}

// The destination an s3 mount's uploads are paced against, which is one provider's rate limit. A mount
// with a key gets an upload queue at init, and one without gets none. The key depends on the storage
// type, not on the credentials. A local mount can carry an old s3Config in its settings, and it must
// not get a queue over its local storage. The key holds the endpoint and bucket only, never user data.
export function buildUploadDestinationKey(config: MountConfig): string | undefined {
    if (config.storageType !== 's3' || !config.s3Config) return undefined;
    return `${config.s3Config.endpoint}/${config.s3Config.bucket}`;
}

// Builds a mount's storage backend from its config. Mount calls it for a live mount, and the backup calls
// it for the mounts of a safety copy, whose stored objects it cleans up with no Home to ask. `baseDir` is
// the mount's own folder, which the s3 backend doesn't use.
export function createMountStorage(config: MountConfig, baseDir: string): StorageBackend {
    if (config.storageType === 's3') {
        // Every caller builds the storage before anything else, so this is the one place that refuses
        // an s3 mount with no bucket.
        if (!config.s3Config) {
            throw new Error(
                `Mount '${config.id}' uses S3 storage but no S3 configuration found. Configure S3 in admin settings first.`,
            );
        }
        return new S3Storage(config.s3Config);
    }
    // LocalStorage serves both local layouts. Mount calls its folder methods, such as rename, only on
    // a path-based mount, so an id-keyed mount never uses them.
    return new LocalStorage(baseDir);
}
