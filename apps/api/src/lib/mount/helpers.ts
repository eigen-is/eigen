// Small pieces that Mount and the code around it share, such as the SQL that finds a path's ancestors,
// the errors of a paths write, and how a mount's settings, config and storage backend are built. Some of them
// work on a mount that no Home has open, such as for a backup or for sizing a home from its files.

import { Database } from 'bun:sqlite';
import * as fs from 'node:fs';
import type { MountConfig, MountSettings } from '@workspace/lib/types';
import { mapStorageType } from '@workspace/lib/types/settings';
import type { SQL } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import { PATHS } from '../config/paths';
import { getS3Config, getServerSettings } from '../config/server-settings';
import { ApiError } from '../core';
import type { StorageBackend } from '../storage';
import { LocalStorage, S3Storage } from '../storage';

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

// A write that raced another: the unique name index gives assertUniqueName's 409, matched by the index's name so a
// clash on the id stays a real error, and the foreign key a 404 for a folder deleted meanwhile.
export function rethrowPathWriteError(e: unknown, name: string): never {
    if (e instanceof Error && e.message.includes(`index 'idx_paths_unique_active_name'`)) {
        throw nameTakenError(name);
    }
    if (e instanceof Error && e.message.includes('FOREIGN KEY constraint failed')) {
        throw new ApiError(404, 'Folder not found');
    }
    throw e;
}

// The 16-byte header is the cheapest proof that a working copy is a database, which an empty or partial download
// fails. An open and an upload refuse such a file, so it never goes up over good stored bytes.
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

// A drive's size read from the file, so a home is sized without opening it; a live Mount reads its folder sizes. The
// open is read-write because a read-only open of a WAL database nobody holds fails for want of its -shm file.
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

// A temp an unclean shutdown left holds the stored database and maybe unsynced writes, never a fraction of it, so one
// far smaller than the last stored size is corrupt. The -wal counts, as a crash leaves the latest writes only there.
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
// Holds the chats of calls that go on now. Nothing outside a call lists or announces what is in it.
export const CALLS_MOUNT_ID = 'calls';

export function createDefaultMountConfig(): MountConfig {
    return { id: DEFAULT_MOUNT_ID, name: DEFAULT_MOUNT_NAME, storageType: 'local', isDefault: true };
}

// Saved with the mount, so a later change to the server defaults leaves it as it is.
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

// The provider whose rate limit an s3 mount's uploads are paced against; no key, no upload queue. It goes by the
// storage type, as a local mount can carry an old s3Config, and holds the endpoint and bucket only.
export function buildUploadDestinationKey(config: MountConfig): string | undefined {
    if (config.storageType !== 's3' || !config.s3Config) return undefined;
    return `${config.s3Config.endpoint}/${config.s3Config.bucket}`;
}

// The backup calls it too, for the mounts of a safety copy it cleans up with no Home. `baseDir` is the mount's own
// folder, which the s3 backend doesn't use.
export function createMountStorage(config: MountConfig, baseDir: string): StorageBackend {
    if (config.storageType === 's3') {
        // Every caller builds the storage first, so this is the one place that refuses an s3 mount with no bucket.
        if (!config.s3Config) {
            throw new Error(
                `Mount '${config.id}' uses S3 storage but no S3 configuration found. Configure S3 in admin settings first.`,
            );
        }
        return new S3Storage(config.s3Config);
    }
    // Both local layouts: Mount calls the folder methods, such as rename, only on a path-based mount.
    return new LocalStorage(baseDir);
}
