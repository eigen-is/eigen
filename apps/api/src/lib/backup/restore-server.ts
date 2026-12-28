// What restoring a whole server does to the staged tree, for the restore command of the launcher. The stage unpacks and
// checks the server archive into a staging folder in the data root and rebuilds the homes there, so that the later swap
// only has to rename folders. It runs beside the live API, whose own users3.db sits next to the tree it writes, so
// nothing imported here may open a file on load. The swap, with Eigen stopped, then drops the staged uploads that
// already reached their bucket.

import { Database } from 'bun:sqlite';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ServerArchiveManifest } from '@workspace/lib/types/backup';
import { BACKUP_OWNER_ID, buildBackupStamp, isSafeFileName } from '@workspace/lib/validation';
import { HOMES_DIRS, homeDirUnder, ORG_HOMES_DIR, PATHS, SERVER_DIR, SERVER_RUNTIME_FILES } from '../config/paths';
import { ApiError } from '../core/errors';
import { isGone } from '../core/local-filesystem';
import { openToCheck } from '../core/managed-database';
import { errnoOf } from '../storage/deadline';
import type { HashedArchiveMember } from './archive';
import {
    copyArchiveMember,
    extractArtifact,
    readArtifactManifest,
    readManifestFile,
    readUnpackedHome,
    withUnpackSlack,
} from './archive';
import { archivePaths, readMountPathRows } from './archive-layout';
import { describeError } from './errors';
import { materializeMount, mountIdsIn, movePath, redateTrash } from './materialize-mount';
import { ARCHIVE_HOME_DIR, buildServerFolderName, INSTALL_FOLDERS, SERVER_ARCHIVE_SERVER_MEMBER } from './paths';
import { requireVerified, verifyFolder } from './verify';

// The staging folder in the data root, data/.restoring, which the swap renames into place.
export const RESTORING_DIR = '.restoring';
// Inside it, the new data/, with the archive's .env.production beside it.
export const RESTORING_DATA_DIR = 'data';

export type ServerArchiveFile = {
    name: string;
    manifest: ServerArchiveManifest;
    members: Map<string, HashedArchiveMember>;
};

// What every member's step of the stage shares.
type StageContext = { dataDir: string; unpackDir: string; s3FromArchive: boolean; stamp: string; now: number };

// At most what the stage takes on the data disk, with the slack and reserve added once.
// An inner manifest is the last entry of its member, so reading one decompresses the whole member.
export async function stageBytesNeeded({ manifest, members }: ServerArchiveFile): Promise<number> {
    const unpacked = new Set([SERVER_ARCHIVE_SERVER_MEMBER, ...manifest.homes.flatMap((home) => home.member ?? [])]);
    let declared = 0;
    for (const entry of manifest.entries) {
        const member = members.get(entry.path);
        const inner = member && unpacked.has(entry.path) ? await readArtifactManifest(member) : undefined;
        declared += inner ? inner.counts.bytes : entry.bytes;
    }
    return withUnpackSlack(declared);
}

// Every member of the archive into `restoringDir`/data, each verified as it lands, and how many pending uploads it holds
// no bytes of. Throws on the first member that is refused; the caller takes the staged tree back.
export async function stageServerArchive(
    archive: ServerArchiveFile,
    restoringDir: string,
    { s3FromArchive, onStep }: { s3FromArchive: boolean; onStep: (step: string) => void },
): Promise<number> {
    const context: StageContext = {
        dataDir: path.join(restoringDir, RESTORING_DATA_DIR),
        unpackDir: path.join(restoringDir, 'unpack'),
        s3FromArchive,
        stamp: buildBackupStamp(new Date()),
        now: Math.floor(Date.now() / 1000),
    };
    onStep("the server's own databases and settings");
    await stageServerMember(archive, context, path.join(context.unpackDir, SERVER_DIR));

    // Each install folder into its folder in data/. The containers that use them give them their owners and modes
    // when they start.
    for (const [name, member] of archive.members) {
        const folder = INSTALL_FOLDERS.find((candidate) => name.startsWith(`${candidate.dir}/`));
        if (!folder) continue;
        const file = name.slice(folder.dir.length + 1);
        if (!(folder.names ? folder.names.includes(file) : isSafeFileName(file))) {
            throw new ApiError(400, `${name} is not a ${folder.what} file`);
        }
        const target = path.join(context.dataDir, folder.dir, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        await copyArchiveMember(member, target);
        fs.chmodSync(target, 0o600);
    }

    const homes = archive.manifest.homes.flatMap((home) => (home.member ? [{ ...home, member: home.member }] : []));
    let missing = 0;
    for (const [index, home] of homes.entries()) {
        onStep(`home ${index + 1} of ${homes.length}: ${home.name}`);
        missing += await stageHome(archive, home, context);
    }
    fs.rmSync(context.unpackDir, { recursive: true, force: true });
    return missing;
}

// Deletes every staged upload the data/ it replaces has uploaded since, which would put older bytes over the newer
// object, and returns how many. Its row stays: the upload queue drops a row whose staged copy is gone.
export function dropSettledUploads(stagedDataDir: string, liveDataDir: string): number {
    let dropped = 0;
    for (const homesDir of HOMES_DIRS) {
        const stagedHomes = path.join(stagedDataDir, homesDir);
        if (!fs.existsSync(stagedHomes)) continue;
        for (const entry of fs.readdirSync(stagedHomes, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            for (const mountId of mountIdsIn(path.join(stagedHomes, entry.name))) {
                const mountDir = path.join(homesDir, entry.name, PATHS.DRIVE.ROOT, mountId);
                dropped += dropSettledIn(path.join(stagedDataDir, mountDir), path.join(liveDataDir, mountDir));
            }
        }
    }
    return dropped;
}

// server/ and org/ out of server.tar.zst. The runtime files are never captured; one found here goes, so the
// restored server draws a new data epoch and every tab from before reloads.
async function stageServerMember(
    archive: ServerArchiveFile,
    { dataDir }: StageContext,
    unpackDir: string,
): Promise<void> {
    const member = archive.members.get(SERVER_ARCHIVE_SERVER_MEMBER);
    if (!member) throw new ApiError(400, `${archive.name} holds no ${SERVER_ARCHIVE_SERVER_MEMBER}`);
    await extractArtifact(member, unpackDir);
    const folder = path.join(unpackDir, buildServerFolderName(new Date(archive.manifest.createdAt)));
    if (readManifestFile(folder)?.kind !== 'server') {
        throw new ApiError(400, `${SERVER_ARCHIVE_SERVER_MEMBER} carries no server manifest`);
    }
    requireVerified(await verifyFolder(folder), SERVER_ARCHIVE_SERVER_MEMBER);
    movePath(path.join(folder, SERVER_DIR), path.join(dataDir, SERVER_DIR));
    if (fs.existsSync(path.join(folder, ORG_HOMES_DIR))) {
        movePath(path.join(folder, ORG_HOMES_DIR), path.join(dataDir, ORG_HOMES_DIR));
    }
    for (const name of Object.values(SERVER_RUNTIME_FILES)) {
        fs.rmSync(path.join(dataDir, SERVER_DIR, name), { force: true });
    }
}

// An s3 mount stays on its bucket and keeps its pending uploads, unless the archive holds its objects and the
// operator asked for them.
async function stageHome(
    archive: ServerArchiveFile,
    home: ServerArchiveManifest['homes'][number] & { member: string },
    { dataDir, unpackDir, s3FromArchive, stamp, now }: StageContext,
): Promise<number> {
    if (!BACKUP_OWNER_ID.test(home.ownerId)) throw new ApiError(400, `${home.ownerId} is not a home id`);
    const member = archive.members.get(home.member);
    if (!member) throw new ApiError(400, `${archive.name} holds no ${home.member}`);
    const unpacked = path.join(unpackDir, home.ownerId);
    await extractArtifact(member, unpacked);
    const { folder, manifest } = readUnpackedHome(unpacked, home.ownerId, home.member);
    requireVerified(await verifyFolder(folder), home.member);
    // --s3-from-archive trusts the outer level, so every home in the archive is captured at it.
    const { level } = manifest;
    if (level !== archive.manifest.level) {
        throw new ApiError(400, `${home.member} is a ${level} capture in a ${archive.manifest.level} archive`);
    }

    const homeDir = homeDirUnder(dataDir, home.ownerId);
    movePath(path.join(folder, ARCHIVE_HOME_DIR), homeDir);
    const carried = manifest.mounts.filter((summary) => !summary.skipped);
    let missing = 0;
    for (const summary of carried) {
        if (summary.storageType !== 's3' || (s3FromArchive && summary.contents !== 'metadata')) {
            await materializeMount(homeDir, summary, stamp);
            continue;
        }
        const mountDir = path.join(homeDir, PATHS.DRIVE.ROOT, summary.id);
        missing += stagePendingUploads(mountDir, summary.contents !== 'metadata');
    }
    const mountIds = carried.map((summary) => summary.id);
    try {
        redateTrash(homeDir, mountIds, now);
    } catch (error) {
        throw new ApiError(400, `the trash of ${home.name} cannot be dated: ${describeError(error)}`);
    }
    fs.rmSync(unpacked, { recursive: true, force: true });
    return missing;
}

// Pending bytes come from staging/ as archived, or from data/ when the archive holds the mount's files. Returns how many
// uploads have none.
function stagePendingUploads(mountDir: string, fromFiles: boolean): number {
    const dataDir = path.join(mountDir, PATHS.DRIVE.DATA_DIR);
    const stagingDir = path.join(mountDir, PATHS.DRIVE.STAGING_DIR);
    let missing = 0;
    const db = new Database(path.join(mountDir, PATHS.DRIVE.METADATA_DB), { readwrite: true, create: false });
    try {
        const rows = fromFiles ? readMountPathRows(db) : [];
        const archivePath = archivePaths(rows);
        const byKey = new Map(rows.filter((row) => row.type === 'file').map((row) => [row.file, row]));
        for (const { storageKey, stagingPath } of readPendingUploads(db)) {
            const staged = path.join(stagingDir, stagingPath);
            const row = byKey.get(storageKey);
            const source = fromFiles ? row && path.join(dataDir, archivePath(row)) : staged;
            if (!source || isGone(source)) {
                missing++;
                continue;
            }
            if (fromFiles) movePath(source, staged);
        }
    } finally {
        db.close();
    }
    if (fromFiles) fs.rmSync(dataDir, { recursive: true, force: true });
    return missing;
}

function dropSettledIn(stagedMountDir: string, liveMountDir: string): number {
    const names = stagedNames(stagedMountDir);
    // Eigen is down meanwhile, so a mount with nothing pending copies no database.
    if (names.size === 0) return 0;
    const pending = readCopy(path.join(stagedMountDir, PATHS.DRIVE.METADATA_DB), readPendingUploads);
    const uploaded = liveUploadedKeys(liveMountDir);
    // Root deletes only names it listed itself: a path joined from a row could lead outside staging/.
    const settled = pending.filter((row) => names.has(row.stagingPath) && uploaded.has(row.storageKey));
    for (const { stagingPath } of settled) {
        fs.rmSync(path.join(stagedMountDir, PATHS.DRIVE.STAGING_DIR, stagingPath), { force: true });
    }
    return settled.length;
}

// Empty for a mount that never ran here or whose metadata.db does not read: a damaged live database is a reason to
// restore, not to refuse. One that could not be copied throws, since nobody knows what it uploaded.
function liveUploadedKeys(liveMountDir: string): ReadonlySet<string> {
    const metadata = path.join(liveMountDir, PATHS.DRIVE.METADATA_DB);
    if (!fs.lstatSync(metadata, { throwIfNoEntry: false })) return new Set();
    const staged = stagedNames(liveMountDir);
    try {
        return readCopy(metadata, (db) => {
            const files = db.query<{ file: string }, []>("SELECT file FROM paths WHERE type = 'file'").all();
            const uploaded = new Set(files.map((row) => row.file));
            // As the upload queue does at its start: a row whose staged copy is gone is no pending upload.
            for (const { storageKey, stagingPath } of readPendingUploads(db)) {
                if (staged.has(stagingPath)) uploaded.delete(storageKey);
            }
            return uploaded;
        });
    } catch (error) {
        // Not a database, damaged pages or no such table. Any other error, such as a full disk, says nothing of it.
        if (!/^SQLITE_(NOTADB|CORRUPT|ERROR)/.test(errnoOf(error) ?? '')) throw error;
        console.warn(
            `${metadata} does not read (${describeError(error)}): every pending upload in the archive is replayed`,
        );
        return new Set();
    }
}

function stagedNames(mountDir: string): ReadonlySet<string> {
    const stagingDir = path.join(mountDir, PATHS.DRIVE.STAGING_DIR);
    return new Set(fs.lstatSync(stagingDir, { throwIfNoEntry: false }) ? fs.readdirSync(stagingDir) : []);
}

// Root never opens a database of the API's user in place: SQLite changes and deletes the files beside it, and one of
// those can be a hard link to a file only root may touch.
function readCopy<T>(file: string, read: (db: Database) => T): T {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eigen-restore-'));
    try {
        const copy = path.join(dir, PATHS.DRIVE.METADATA_DB);
        for (const suffix of ['', '-wal']) {
            const found = fs.lstatSync(`${file}${suffix}`, { throwIfNoEntry: false });
            if (!found && suffix) continue;
            // Copying a fifo would wait forever for a writer.
            if (!found?.isFile()) throw new Error(`${file}${suffix} is not a plain file`);
            fs.copyFileSync(`${file}${suffix}`, `${copy}${suffix}`);
        }
        const db = openToCheck(copy);
        try {
            return read(db);
        } finally {
            db.close();
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function readPendingUploads(db: Database): { storageKey: string; stagingPath: string }[] {
    return db
        .query<{ storageKey: string; stagingPath: string }, []>('SELECT storageKey, stagingPath FROM pending_uploads')
        .all();
}
