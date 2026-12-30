import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import {
    chmodSync,
    cpSync,
    existsSync,
    linkSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { teamOwnerId } from '@workspace/lib/types';
import type { BackupLevel, ServerArchiveManifest } from '@workspace/lib/types/backup';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DrivePath } from '@workspace/lib/types/drive';
import pkg from '../../../../../package.json' with { type: 'json' };
import { CANNOT_OPEN, DECLINED } from '../../cli/install';
import { INSTALL_COPIES } from '../../cli/restore-install-copy';
import * as archiveModule from '../../lib/backup/archive';
import {
    copyArchiveMember,
    createServerArchiveWriter,
    extractArtifact,
    packFolder,
    readArtifactManifest,
    withUnpackSlack,
} from '../../lib/backup/archive';
import { ARCHIVE_MANIFEST_FILE, getBackupsDir, SERVER_ARCHIVE_SERVER_MEMBER } from '../../lib/backup/paths';
import { stageBytesNeeded, stageServerArchive } from '../../lib/backup/restore-server';
import { startServerBackup } from '../../lib/backup/server-job';
import * as verifyModule from '../../lib/backup/verify';
import { DATA_LOCK_FILE, lockDataDir } from '../../lib/config/data-lock';
import {
    GUEST_HOMES_DIR,
    homeDirUnder,
    ORG_HOMES_DIR,
    PATHS,
    SERVER_DATABASES,
    SERVER_DIR,
    SERVER_FILES,
    SERVER_RUNTIME_FILES,
} from '../../lib/config/paths';
import { getPublicConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home/get-home';
import { runUpdatePass } from '../../lib/home/update-pass';
import { MAIL_DB_CONFIG } from '../../lib/mail/db-config';
import type { Mount } from '../../lib/mount/mount';
import { writeSecurityLog } from '../../lib/security-log/security-log';
import { LocalStorage } from '../../lib/storage/local-storage';
import type { RealShapeHome } from '../backup/backup-test-helpers';
import {
    expectRealShape,
    holdLock,
    readServerManifest,
    realShapeHome,
    removeServerRecords,
    waitForJob,
} from '../backup/backup-test-helpers';
import { runOn, schemaVersionAt } from '../db-test-helpers';
import type { GetLocalDatabase } from '../fault-storage-helpers';
import {
    createGetLocalDatabase,
    createHomeFaultMount,
    createS3MountConfig,
    FaultStorage,
    openFaultMount,
    pendingUploadCount,
    registerFaultMount,
    unregisterFaultMount,
} from '../fault-storage-helpers';
import { seedFile } from '../mount-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    createTeam,
    driveTrash,
    driveUpload,
    freshUser,
    getTestContext,
    openMetadataFile,
} from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { testUnlessRoot } from '../unreadable-test-helpers';
import {
    ageMountToV9,
    ageNotificationsToV2,
    onDataRoot,
    registryPath,
    share,
    sharesIn,
} from '../update-pass-test-helpers';
import { eventually, findOrFail, present } from '../wait-test-helpers';

// ./eigen restore as the launcher runs it: `restore <archive> --stage` as uid 1000 while Eigen runs, on the data
// root the API uses, then `restore --swap` as root in the install folder with Eigen stopped. Both run here as
// subprocesses on a scratch install; the archives are real whole-server archives of this file's fixture.

const RESTORE_CLI = join(import.meta.dir, '../../cli/restore.ts');
const ARCHIVED_ENV =
    'DOMAIN=archived.example.org\nEIGEN_VERSION=0.3.1\nEIGEN_API_IMAGE=ghcr.io/eigen-is/eigen/api@sha256:abc\n';
const RELEASE_ENV = 'DOMAIN=here.example.org\nEIGEN_VERSION=0.3.0\n';
const DKIM_KEY = '-----BEGIN PRIVATE KEY-----\narchived\n-----END PRIVATE KEY-----\n';
const TLS_KEY = '-----BEGIN PRIVATE KEY-----\narchived tls\n-----END PRIVATE KEY-----\n';
const S3_MOUNT_ID = 'restore-cli-s3';
const ASIDE = /^data\.pre-restore-\d{8}-\d{6}$/;

const SWAP_MARKER = '.eigen/restore-swap';
const SWAP_LOCK = '.eigen/restore.lock';
const dirs: string[] = [];
// Each install holds a restored copy of the fixture's homes, so each test's go with it: all at once outlast a hook's
// deadline.
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Every file below `dir`, as whole paths.
function listFiles(dir: string): string[] {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name));
}

function scratch(prefix: string): string {
    const dir = mkdtempSync(join(TEST_DATA_DIR, prefix));
    dirs.push(dir);
    return dir;
}

// An install folder as the launcher leaves one: .env.production, data/ with something in it, .eigen/.
function install(env = RELEASE_ENV): string {
    const dir = scratch('restore-install-');
    writeFileSync(join(dir, '.env.production'), env, { mode: 0o600 });
    mkdirSync(join(dir, 'data/home/old'), { recursive: true });
    writeFileSync(join(dir, 'data/home/old/notes.txt'), 'kept aside\n');
    mkdirSync(join(dir, 'data/server'), { recursive: true });
    writeFileSync(join(dir, 'data/server', SERVER_RUNTIME_FILES.epoch), 'epoch-before');
    mkdirSync(join(dir, 'data/server', SERVER_FILES.securityLog));
    writeFileSync(join(dir, 'data/server', SERVER_FILES.securityLog, `${LOG_DAY}.jsonl`), REPLACED_LINE);
    mkdirSync(join(dir, '.eigen'));
    return dir;
}

// `preamble` runs before cli/restore.ts loads, to spy on what the run cannot show from outside. `input` answers the
// questions, a line each.
async function restoreCli(dir: string, args: string[], { preamble = [], env = {}, input }: CliSeams = {}) {
    const script = [
        `import { parseArgs } from 'node:util';`,
        ...preamble,
        `const { RESTORE_OPTIONS, restore } = await import(${JSON.stringify(RESTORE_CLI)});`,
        'const { values, positionals } = parseArgs({ args: process.argv.slice(1), options: RESTORE_OPTIONS, allowPositionals: true });',
        'await restore(positionals[0], values);',
    ].join('\n');
    const proc = Bun.spawn([process.execPath, '-e', script, '--', ...args], {
        cwd: dir,
        env: {
            PATH: process.env['PATH'],
            HOME: process.env['HOME'],
            NO_COLOR: '1',
            EIGEN_DATA_ROOT: join(dir, 'data'),
            EIGEN_ENV_FILE: join(dir, '.env.production'),
            EIGEN_BACKUPS_DIR: getBackupsDir(),
            ...env,
        },
        stdin: input === undefined ? 'ignore' : new Blob([input]),
        stdout: 'pipe',
        stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ]);
    return { stdout, stderr, code };
}

type CliSeams = { preamble?: string[]; env?: Record<string, string>; input?: string };

async function stage(dir: string, archive: string, ...flags: string[]) {
    return restoreCli(dir, [archive, '--stage', '--yes', ...flags]);
}

async function swap(dir: string) {
    return restoreCli(dir, ['--swap']);
}

async function stageAndSwap(dir: string, archive: string): Promise<string> {
    const staged = await stage(dir, archive);
    expect(staged.stderr).toBe('');
    expect(staged.code).toBe(0);
    const swapped = await swap(dir);
    expect(swapped.stderr).toBe('');
    expect(swapped.code).toBe(0);
    return `${staged.stdout}${swapped.stdout}`;
}

function modeOf(path: string): number {
    return statSync(path).mode & 0o7777;
}

function asideDirs(dir: string): string[] {
    return readdirSync(dir).filter((name) => ASIDE.test(name));
}

// What a refusal leaves: nothing staged, nothing moved, no marker.
function expectUntouched(dir: string): void {
    expect(readFileSync(join(dir, 'data/home/old/notes.txt'), 'utf8')).toBe('kept aside\n');
    expect(existsSync(join(dir, 'data/.restoring'))).toBe(false);
    expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
    expect(asideDirs(dir)).toEqual([]);
}

async function backup(level: BackupLevel): Promise<string> {
    const started = await startServerBackup({ level, reason: 'manual' });
    const job = await waitForJob(started.id);
    expect(job.error).toBeUndefined();
    return join(getBackupsDir(), present(job.artifact, 'the archive the server job names'));
}

// A copy of `source` with its members changed: `replace` swaps a member's bytes for a file, `drop` leaves one out,
// `extra` adds members, and `manifest` edits the manifest the copy closes with.
async function craft(
    source: string,
    {
        replace = {},
        drop = () => false,
        extra = [],
        manifest = (m) => m,
    }: {
        replace?: Record<string, string>;
        drop?: (name: string) => boolean;
        extra?: { name: string; file: string }[];
        manifest?: (m: Omit<ServerArchiveManifest, 'entries'>) => Omit<ServerArchiveManifest, 'entries'>;
    },
): Promise<string> {
    const work = scratch('restore-craft-');
    const { members, manifest: original } = await readServerManifest(source);
    const target = join(work, basename(source));
    const writer = await createServerArchiveWriter(target);
    try {
        for (const [index, member] of members.slice(0, -1).entries()) {
            if (drop(member.name)) continue;
            let file = replace[member.name];
            if (!file) {
                file = join(work, `member-${index}`);
                await copyArchiveMember(member, file);
            }
            await writer.appendFile(member.name, file);
        }
        for (const { name, file } of extra) await writer.appendFile(name, file);
        const { entries: _, ...fields } = original;
        await writer.finish(manifest(fields));
    } finally {
        await writer.abort();
    }
    return target;
}

// A raw tar: what packFolder never writes, a link, a device, a setuid mode, a path that climbs out.
function tarHeader(name: string, type: string, mode: number, size: number, link: string): Buffer {
    const header = Buffer.alloc(512);
    header.write(name.slice(0, 100), 0);
    header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
    header.write('00000000000\0', 136);
    header.write('        ', 148);
    header.write(type, 156);
    header.write(link, 157);
    header.write('ustar\x0000', 257);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    return header;
}

function tarOf(entries: { name: string; type: string; mode?: number; body?: Uint8Array; link?: string }[]): Uint8Array {
    const blocks: Uint8Array[] = [];
    const padding = (size: number) => new Uint8Array((512 - (size % 512)) % 512);
    for (const { name, type, mode = 0o644, body = new Uint8Array(0), link = '' } of entries) {
        // A name past 100 bytes rides in a GNU long-name entry in front of its own.
        const bytes = Buffer.from(`${name}\0`);
        if (bytes.length > 100)
            blocks.push(tarHeader('././@LongLink', 'L', 0o644, bytes.length, ''), bytes, padding(bytes.length));
        blocks.push(tarHeader(name, type, mode, body.length, link), body, padding(body.length));
    }
    blocks.push(new Uint8Array(1024));
    return Buffer.concat(blocks);
}

function memberOf<T extends { name: string }>(members: T[], name: string): T {
    return findOrFail(members, (member) => member.name === name, `the archive holds no member ${name}`);
}

function homeMemberOf(manifest: ServerArchiveManifest, ownerId: string): string {
    const home = findOrFail(manifest.homes, (candidate) => candidate.ownerId === ownerId, `no home ${ownerId}`);
    return present(home.member, `a member of home ${ownerId}`);
}

// A home member of `archive` rewritten through tarOf: every file and folder of the real one, as found on disk.
async function rewrittenMember(
    archive: string,
    ownerId: string,
    change: (entries: Parameters<typeof tarOf>[0]) => Parameters<typeof tarOf>[0],
): Promise<{ name: string; file: string }> {
    const { members, manifest } = await readServerManifest(archive);
    const name = homeMemberOf(manifest, ownerId);
    const work = scratch('restore-member-');
    await extractArtifact(memberOf(members, name), join(work, 'tree'));
    const entries: Parameters<typeof tarOf>[0] = [];
    for (const rel of new Bun.Glob('**/*').scanSync({ cwd: join(work, 'tree'), onlyFiles: false, dot: true })) {
        const abs = join(work, 'tree', rel);
        if (statSync(abs).isDirectory()) entries.push({ name: `${rel}/`, type: '5', mode: 0o755 });
        else entries.push({ name: rel, type: '0', body: readFileSync(abs) });
    }
    const file = join(work, 'member.tar.zst');
    writeFileSync(file, Bun.zstdCompressSync(tarOf(change(entries))));
    return { name, file };
}

// server.tar.zst of `archive` with the data epoch files in server/, listed in its manifest like any other file.
async function serverMemberWithEpochs(archive: string): Promise<Record<string, string>> {
    const { members } = await readServerManifest(archive);
    const work = scratch('restore-server-member-');
    await extractArtifact(memberOf(members, SERVER_ARCHIVE_SERVER_MEMBER), join(work, 'tree'));
    const [folder] = readdirSync(join(work, 'tree'));
    const root = join(work, 'tree', folder);
    const manifest = JSON.parse(readFileSync(join(root, ARCHIVE_MANIFEST_FILE), 'utf8'));
    for (const name of [SERVER_RUNTIME_FILES.epoch, SERVER_RUNTIME_FILES.homeEpochs]) {
        const body = `${name} of the archived server`;
        writeFileSync(join(root, 'server', name), body);
        const sha256 = new Bun.CryptoHasher('sha256').update(body).digest('hex');
        manifest.entries.push({ path: `server/${name}`, bytes: body.length, sha256 });
    }
    writeFileSync(join(root, ARCHIVE_MANIFEST_FILE), JSON.stringify(manifest));
    await packFolder(root, join(work, SERVER_ARCHIVE_SERVER_MEMBER));
    return { [SERVER_ARCHIVE_SERVER_MEMBER]: join(work, SERVER_ARCHIVE_SERVER_MEMBER) };
}

// server.tar.zst of `archive` with its eigen.db stamped as before the update pass of 0.5.0 ran.
async function serverMemberBeforeTheMark(archive: string): Promise<Record<string, string>> {
    const { members } = await readServerManifest(archive);
    const work = scratch('restore-server-before-mark-');
    await extractArtifact(memberOf(members, SERVER_ARCHIVE_SERVER_MEMBER), join(work, 'tree'));
    const [folder] = readdirSync(join(work, 'tree'));
    const root = join(work, 'tree', folder);
    const registry = `${SERVER_DIR}/${SERVER_DATABASES.shares}`;
    runOn(join(root, registry), 'UPDATE __schema_version SET version = 1');
    const manifest = JSON.parse(readFileSync(join(root, ARCHIVE_MANIFEST_FILE), 'utf8'));
    const body = readFileSync(join(root, registry));
    const entry = manifest.entries.find((candidate: { path: string }) => candidate.path === registry);
    entry.bytes = body.length;
    entry.sha256 = new Bun.CryptoHasher('sha256').update(body).digest('hex');
    writeFileSync(join(root, ARCHIVE_MANIFEST_FILE), JSON.stringify(manifest));
    await packFolder(root, join(work, SERVER_ARCHIVE_SERVER_MEMBER));
    return { [SERVER_ARCHIVE_SERVER_MEMBER]: join(work, SERVER_ARCHIVE_SERVER_MEMBER) };
}

// A home member of `archive` with `edit` run on its unpacked folder, and its manifest's entries hashed again.
async function editedMember(
    archive: string,
    ownerId: string,
    edit: (folder: string) => void,
): Promise<Record<string, string>> {
    const { members, manifest } = await readServerManifest(archive);
    const name = homeMemberOf(manifest, ownerId);
    const work = scratch('restore-edited-');
    await extractArtifact(memberOf(members, name), join(work, 'tree'));
    const [folder] = readdirSync(join(work, 'tree'));
    const root = join(work, 'tree', folder);
    edit(root);
    const inner = JSON.parse(readFileSync(join(root, ARCHIVE_MANIFEST_FILE), 'utf8'));
    for (const entry of inner.entries) {
        const body = readFileSync(join(root, entry.path));
        entry.bytes = body.length;
        entry.sha256 = new Bun.CryptoHasher('sha256').update(body).digest('hex');
    }
    writeFileSync(join(root, ARCHIVE_MANIFEST_FILE), JSON.stringify(inner));
    await packFolder(root, join(work, 'member.tar.zst'));
    return { [name]: join(work, 'member.tar.zst') };
}

// `archive` with one more pending row in the s3 mount, for a key whose bytes it does not hold.
async function withUnbackedPendingRow(archive: string): Promise<string> {
    const replace = await editedMember(archive, s3User.id, (folder) => {
        const db = new Database(join(folder, 'home/mounts', S3_MOUNT_ID, PATHS.DRIVE.METADATA_DB));
        try {
            db.run(
                "INSERT INTO pending_uploads (storageKey, stagingPath, enqueuedAt, nextAttemptAt) VALUES ('no-such-key', 'no-such-upload', 0, 0)",
            );
        } finally {
            db.close();
        }
    });
    return craft(archive, { replace });
}

// The s3 mount as it runs here: a metadata.db whose pending rows are `pending`, key to staged name, each staged, and
// whose files are at the storage keys `files`. WAL and closed, as an idle home leaves it on Linux: no -wal or -shm
// beside it.
function liveS3Mount(dir: string, pending: Record<string, string>, files = [stagedUploadKey]): void {
    const mount = join(homeDirOf(dir, s3User.id), 'mounts', S3_MOUNT_ID);
    mkdirSync(join(mount, PATHS.DRIVE.STAGING_DIR), { recursive: true });
    const metadata = join(mount, PATHS.DRIVE.METADATA_DB);
    const db = new Database(metadata);
    try {
        db.run('PRAGMA journal_mode = WAL');
        db.run('CREATE TABLE paths (id TEXT PRIMARY KEY, type TEXT NOT NULL, file TEXT NOT NULL)');
        for (const [index, key] of files.entries())
            db.run("INSERT INTO paths VALUES (?, 'file', ?)", [`f${index}`, key]);
        db.run('CREATE TABLE pending_uploads (storageKey TEXT PRIMARY KEY, stagingPath TEXT NOT NULL)');
        for (const [key, name] of Object.entries(pending)) {
            db.run('INSERT INTO pending_uploads VALUES (?, ?)', [key, name]);
            writeFileSync(join(mount, PATHS.DRIVE.STAGING_DIR, name), 'pending here');
        }
        db.run('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
        db.close();
    }
    for (const suffix of ['-wal', '-shm']) rmSync(`${metadata}${suffix}`, { force: true });
}

function homeDirOf(dir: string, ownerId: string): string {
    return homeDirUnder(join(dir, 'data'), ownerId);
}

let ctx: TestContext;
let alice: TestUser;
let aliceMountId: string;
let trashedId: string;
let teamOwner: string;
let teamName: string;
let s3User: TestUser;
let s3Mount: Mount;
let s3Fault: FaultStorage;
let s3Backing: string;
let stagedUploadName: string;
let stagedUploadKey: string;
let fullArchive: string;
// The archive's day of the security log, the line the archive holds for it, and the line the restore replaces.
const LOG_DAY = '2026-11-02';
const REPLACED_LINE = '{"kind":"started","version":"replaced"}\n';
const ARCHIVED_LINE = `${JSON.stringify({ at: `${LOG_DAY}T09:00:00.000Z`, kind: 'started', version: 'archived' })}\n`;
let fullS3Archive: string;
let realShape: RealShapeHome;

beforeAll(async () => {
    ctx = await getTestContext();
    alice = ctx.alice.user;
    for (const user of [ctx.alice.user, ctx.bob.user, ctx.charlie.user]) await getHome(user.id);
    teamName = `Restore CLI Team ${crypto.randomUUID()}`;
    teamOwner = teamOwnerId(await createTeam(ctx, getPublicConfig().orgId, teamName));
    await getHome(teamOwner);
    realShape = await realShapeHome();

    const mounts = await assertJson<{ id: string }[]>(
        await authedRequest(alice.sessionToken, `/drive/${alice.id}/mounts`),
    );
    aliceMountId = mounts[0].id;
    const root = await assertJson<DrivePath>(
        await authedRequest(alice.sessionToken, `/drive/${alice.id}/${aliceMountId}/root`),
    );
    await driveUpload(alice.sessionToken, alice.id, aliceMountId, root.id, new File(['kept bytes'], 'kept.txt'));
    const trashed = await driveUpload<DrivePath>(
        alice.sessionToken,
        alice.id,
        aliceMountId,
        root.id,
        new File(['trashed bytes'], 'trashed.txt'),
    );
    trashedId = trashed.id;
    const deleted = await driveTrash(alice.sessionToken, alice.id, aliceMountId, [trashedId]);
    expect(await assertJson<BulkResult>(deleted)).toEqual({ failed: [] });
    // Trashed long ago, so a purge at the next boot would take it: the restore has to start its clock over.
    const live = openMetadataFile(join((await getHome(alice.id)).homeDir, 'mounts', aliceMountId, 'metadata.db'));
    try {
        live.run('UPDATE paths SET trashedAt = 1000 WHERE id = ?', [trashedId]);
    } finally {
        live.close();
    }

    // The s3 home: one upload still waiting in staging/, its PUT parked, which a Full archive carries.
    s3User = await freshUser('Restore S3');
    const s3Home = await getHome(s3User.id);
    s3Backing = mkdtempSync(join(TEST_DATA_DIR, 'restore-s3-backing-'));
    ({ mount: s3Mount, fault: s3Fault } = await createHomeFaultMount(s3Home, S3_MOUNT_ID, s3Backing));
    await s3Mount.init();
    registerFaultMount(s3Home.drive, s3Mount);
    const s3Root = (await s3Mount.getRootFolder()).id;
    const bytes = new TextEncoder().encode('in the bucket');
    const pending = await seedFile(s3Mount, s3Root, 'pending.txt', 'text/plain', bytes.byteLength, bytes);
    await s3Mount.uploadQueue?.drain({ flushNow: true });
    const key = await s3Mount.getStorageKey(pending);
    s3Fault.parkWrites = true;
    const queue = present(s3Mount.uploadQueue, 'the s3 upload queue');
    const stagingPath = queue.newStagingPath();
    await Bun.write(stagingPath, 'not in the bucket yet');
    queue.enqueueStaged(key, stagingPath, false);
    await s3Fault.waitForParked((write) => write.key === key);
    stagedUploadName = basename(stagingPath);
    stagedUploadKey = key;

    mkdirSync(join(TEST_DATA_DIR, 'dkim'), { recursive: true });
    writeFileSync(join(TEST_DATA_DIR, 'dkim/eigen.private'), DKIM_KEY);
    writeFileSync(join(TEST_DATA_DIR, 'dkim/eigen.txt'), 'eigen._domainkey IN TXT "v=DKIM1"\n');
    const envFile = join(TEST_DATA_DIR, 'archived.env');
    writeFileSync(envFile, ARCHIVED_ENV);
    process.env['EIGEN_ENV_FILE'] = envFile;

    // Out again once archived: the status tests read this folder as the mail server's certificate.
    const certs = join(TEST_DATA_DIR, 'certs');
    mkdirSync(certs, { recursive: true });
    writeFileSync(join(certs, 'cert.pem'), 'archived certificate');
    writeFileSync(join(certs, 'key.pem'), TLS_KEY);
    // A day of the security log, as the archive will hold it.
    setSystemTime(new Date(`${LOG_DAY}T09:00:00Z`));
    writeSecurityLog({ kind: 'started', version: 'archived' });
    setSystemTime();
    try {
        fullArchive = await backup('full');
        fullS3Archive = await backup('full-s3');
    } finally {
        rmSync(certs, { recursive: true, force: true });
    }
});

afterAll(async () => {
    delete process.env['EIGEN_ENV_FILE'];
    s3Fault.parkWrites = false;
    await s3Fault.landAllRemaining();
    unregisterFaultMount((await getHome(s3User.id)).drive, S3_MOUNT_ID);
    await s3Mount.closeAllDatabases();
    rmSync(s3Backing, { recursive: true, force: true });
    // The backups folder is the whole suite's: a later file lists its server archives.
    removeServerRecords();
});

describe('restore --stage and --swap', () => {
    test('a Full archive onto an empty data dir brings back every home, the server databases and log, env, DKIM and TLS, and keeps the old data aside', async () => {
        const dir = install();
        const { manifest } = await readServerManifest(fullArchive);
        const out = await stageAndSwap(dir, basename(fullArchive));

        for (const home of manifest.homes.filter((h) => h.member)) {
            expect(existsSync(homeDirOf(dir, home.ownerId))).toBe(true);
        }
        const files = [...new Bun.Glob('mounts/**/*').scanSync({ cwd: homeDirOf(dir, alice.id) })];
        const bodies = files.map((file) => readFileSync(join(homeDirOf(dir, alice.id), file), 'utf8'));
        expect(bodies).toContain('kept bytes');
        expect(existsSync(join(homeDirOf(dir, teamOwner), 'mounts'))).toBe(true);

        const users = new Database(join(dir, 'data/server', SERVER_DATABASES.users), { readonly: true });
        try {
            expect(users.query('SELECT id FROM user WHERE id = ?').get(alice.id)).toEqual({ id: alice.id });
        } finally {
            users.close();
        }
        expect(existsSync(join(dir, 'data/server', SERVER_DATABASES.shares))).toBe(true);
        expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe(ARCHIVED_ENV);
        expect(readFileSync(join(dir, 'data/dkim/eigen.private'), 'utf8')).toBe(DKIM_KEY);
        expect(readFileSync(join(dir, 'data/certs/key.pem'), 'utf8')).toBe(TLS_KEY);
        expect(readFileSync(join(dir, 'data/certs/cert.pem'), 'utf8')).toBe('archived certificate');

        // What it replaced is aside, whole, and nothing of the restore's own is left.
        const [aside] = asideDirs(dir);
        expect(readFileSync(join(dir, aside, 'home/old/notes.txt'), 'utf8')).toBe('kept aside\n');
        const envAside = findOrFail(readdirSync(dir), (name) => name.startsWith('.env.production.pre-restore-'));
        expect(readFileSync(join(dir, envAside), 'utf8')).toBe(RELEASE_ENV);
        // eigen's finish_swap greps 'Kept aside: ' to tell what this swap kept from what was there before it.
        expect(out.split('\n')).toContain(`◇  Kept aside: ${aside}, ${envAside}`);
        expect(existsSync(join(dir, 'data/.restoring'))).toBe(false);
        expect(existsSync(join(dir, aside, '.restoring'))).toBe(false);
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
        expect(statSync(join(dir, '.env.production')).mode & 0o777).toBe(0o600);

        // The security log comes back as the archive holds it, and the one it replaced stays aside.
        const logDay = join('server', SERVER_FILES.securityLog, `${LOG_DAY}.jsonl`);
        expect(readFileSync(join(dir, 'data', logDay), 'utf8')).toBe(ARCHIVED_LINE);
        expect(readFileSync(join(dir, aside, logDay), 'utf8')).toBe(REPLACED_LINE);
    });

    test('a home that stores files by name comes back with every renamed, trashed and versioned item', async () => {
        const dir = install();
        await stageAndSwap(dir, basename(fullArchive));
        expectRealShape(homeDirOf(dir, realShape.user.id), realShape);
    });

    test('a server with a stray file in data/org restores, and the file comes back too', async () => {
        const org = join(TEST_DATA_DIR, ORG_HOMES_DIR);
        const stray = join(org, '.DS_Store');
        mkdirSync(org, { recursive: true });
        writeFileSync(stray, 'left by Finder');
        let archive: string;
        try {
            archive = await backup('full');
        } finally {
            rmSync(stray);
        }
        const dir = install();
        await stageAndSwap(dir, basename(archive));
        expect(readFileSync(join(dir, 'data', ORG_HOMES_DIR, '.DS_Store'), 'utf8')).toBe('left by Finder');
    });

    test('on a new machine, whose data/ is empty and whose .env.production is the archive’s, nothing is kept aside', async () => {
        const dir = scratch('restore-new-machine-');
        mkdirSync(join(dir, 'data'));
        mkdirSync(join(dir, '.eigen'));
        writeFileSync(join(dir, '.env.production'), ARCHIVED_ENV, { mode: 0o600 });
        const out = await stageAndSwap(dir, basename(fullArchive));
        expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe(ARCHIVED_ENV);
        expect(readdirSync(dir).filter((name) => name.includes('.pre-restore-'))).toEqual([]);
        expect(out).not.toContain('Kept aside');
    });

    test('the stage names each part as it stages it, the server’s own before the homes', async () => {
        const { stdout } = await stage(install(), basename(fullArchive));
        expect(stdout).toContain("│  the server's own databases and settings\n│  home 1 of ");
    });

    test('the data epoch changes: no epoch file survives, so every open tab reloads', async () => {
        const withEpochs = await craft(fullArchive, { replace: await serverMemberWithEpochs(fullArchive) });
        for (const archive of [fullArchive, withEpochs]) {
            const dir = install();
            await stageAndSwap(dir, archive);
            for (const name of [SERVER_RUNTIME_FILES.epoch, SERVER_RUNTIME_FILES.homeEpochs]) {
                expect(existsSync(join(dir, 'data/server', name))).toBe(false);
            }
        }
    });

    test('the trash starts over: every trashed row is dated at the restore', async () => {
        const dir = install();
        const before = Math.floor(Date.now() / 1000);
        await stageAndSwap(dir, basename(fullArchive));
        const after = Math.ceil(Date.now() / 1000);
        const db = new Database(join(homeDirOf(dir, alice.id), 'mounts', aliceMountId, 'metadata.db'), {
            readonly: true,
        });
        try {
            const row = db
                .query<{ trashedAt: number }, [string]>('SELECT trashedAt FROM paths WHERE id = ?')
                .get(trashedId);
            const during = Array.from({ length: after - before + 1 }, (_, offset) => before + offset);
            expect(during).toContain(present(row, 'the trashed row').trashedAt);
        } finally {
            db.close();
        }
    });

    test('the stage names the homes not in the archive and those in it with warnings', async () => {
        const dir = install();
        const failed = { ownerId: 'f'.repeat(32), kind: 'user' as const, name: 'Gone', failed: 'disk full' };
        const warned = await craft(fullArchive, {
            manifest: (m) => ({
                ...m,
                homes: [
                    ...m.homes.map((home) =>
                        home.ownerId === alice.id ? { ...home, warnings: ['mount x: a.png', 'mount y: b'] } : home,
                    ),
                    failed,
                ],
            }),
        });
        const { manifest } = await readServerManifest(fullArchive);
        const { name } = findOrFail(manifest.homes, (home) => home.ownerId === alice.id);
        const staged = await stage(dir, warned);
        expect(staged.code).toBe(0);
        expect(staged.stdout).toContain(
            `; not in it: Gone (disk full); with warnings: ${name} (mount x: a.png; mount y: b)`,
        );
    });

    test('an archive named with a level this version does not have is refused like any other unreadable archive', async () => {
        const dir = install();
        const light = join(scratch('restore-light-'), 'server-pre-update-light-20260930-020304.tar');
        writeFileSync(light, 'not a server archive of this version');
        const result = await stage(dir, light);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('server-pre-update-light-20260930-020304.tar is not an Eigen server archive');
        expectUntouched(dir);
    });

    test('an archive of a newer Eigen is refused before anything moves', async () => {
        const dir = install();
        const newer = await craft(fullArchive, { manifest: (m) => ({ ...m, appVersion: '99.0.0' }) });
        const result = await stage(dir, newer);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('99.0.0');
        expectUntouched(dir);
    });

    test('an archive whose version is no version is refused as one of a newer Eigen', async () => {
        const dir = install();
        const unknown = await craft(fullArchive, { manifest: (m) => ({ ...m, appVersion: 'dev' }) });
        const result = await stage(dir, unknown);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('is an archive of Eigen dev; this install runs');
        expectUntouched(dir);
    });

    test('an archive of a release install is refused on a local build', async () => {
        const dir = install('DOMAIN=here.example.org\n');
        const result = await stage(dir, fullArchive);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('a release install');
        expect(result.stderr).toContain('a local build');
        expectUntouched(dir);
    });

    test('a member that climbs out of the archive is refused before anything moves', async () => {
        const dir = install();
        const evil = join(scratch('restore-evil-'), 'evil');
        writeFileSync(evil, 'evil');
        const crafted = await craft(fullArchive, { extra: [{ name: '../../escape', file: evil }] });
        const result = await stage(dir, crafted);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('escape');
        expectUntouched(dir);
    });

    for (const [what, entry] of [
        ['a link', { type: '2', link: '/etc' }],
        ['a hard link', { type: '1', link: 'etc/passwd' }],
        ['a device', { type: '3' }],
        ['a path that climbs out', { type: '0', climb: true }],
    ] as const) {
        test(`a home member holding ${what} is refused before anything moves`, async () => {
            const dir = install();
            const member = await rewrittenMember(fullArchive, alice.id, (entries) => [
                ...entries,
                {
                    name: 'climb' in entry ? `home-${alice.id}/../../outside` : `home-${alice.id}/home/evil`,
                    type: entry.type,
                    link: 'link' in entry ? entry.link : '',
                },
            ]);
            const crafted = await craft(fullArchive, { replace: { [member.name]: member.file } });
            const result = await stage(dir, crafted);
            expect(result.code).toBe(1);
            expect(result.stderr).toContain('refusing');
            expectUntouched(dir);
        });
    }

    test('a setuid mode is stripped', async () => {
        const dir = install();
        const member = await rewrittenMember(fullArchive, alice.id, (entries) =>
            entries.map((entry) => (entry.name.endsWith('settings.json') ? { ...entry, mode: 0o4755 } : entry)),
        );
        const crafted = await craft(fullArchive, { replace: { [member.name]: member.file } });
        const result = await stage(dir, crafted);
        expect(result.stderr).toBe('');
        expect(result.code).toBe(0);
        const settings = join(dir, 'data/.restoring/data/home', alice.id, 'settings.json');
        expect(statSync(settings).mode & 0o7000).toBe(0);
    });

    // rewrittenMember writes 0755 folders and 0644 files.
    test("an archive's 0644 files and 0755 folders stage for the API's user alone", async () => {
        const dir = install();
        const member = await rewrittenMember(fullArchive, alice.id, (entries) => entries);
        const crafted = await craft(fullArchive, { replace: { [member.name]: member.file } });
        const result = await stage(dir, crafted);
        expect(result.stderr).toBe('');
        expect(result.code).toBe(0);
        const home = join(dir, 'data/.restoring/data/home', alice.id);
        expect(statSync(home).mode & 0o7777).toBe(0o700);
        expect(statSync(join(home, 'mounts')).mode & 0o7777).toBe(0o700);
        expect(statSync(join(home, 'settings.json')).mode & 0o7777).toBe(0o600);
    });

    // The floor for an archive from before 0.5.0 is the per-home restore's alone. A whole-server archive brings its
    // own accounts and its own eigen.db below the mark, so the update pass converts it at the next start. A rollback
    // stages the backup from before the update this way.
    test('an archive whose homes are from before 0.5.0 stages and swaps in, and the next start converts it with its own accounts', async () => {
        const dir = install();
        const bob = (await getTestContext()).bob.user;
        const aliceMetadata = join('home/mounts', aliceMountId, PATHS.DRIVE.METADATA_DB);
        const replace = {
            ...(await editedMember(fullArchive, alice.id, (folder) => {
                ageMountToV9(join(folder, aliceMetadata), [share(bob.email)]);
                ageNotificationsToV2(join(folder, 'home', PATHS.NOTIFICATIONS.DB));
            })),
            ...(await serverMemberBeforeTheMark(fullArchive)),
        };

        await stageAndSwap(dir, await craft(fullArchive, { replace }));
        const restored = join(dir, 'data/home', alice.id, 'mounts', aliceMountId, PATHS.DRIVE.METADATA_DB);
        expect(sharesIn(restored)).toEqual({ 'shared-file': [bob.email] });

        const logged = spyOn(console, 'log').mockImplementation(() => {});
        try {
            await onDataRoot(join(dir, 'data'), runUpdatePass);
        } finally {
            logged.mockRestore();
        }

        expect(sharesIn(restored)).toEqual({ 'shared-file': [bob.id] });
        expect(schemaVersionAt(join(dir, 'data/home', alice.id, PATHS.NOTIFICATIONS.DB))).toBe(3);
        expect(schemaVersionAt(registryPath(join(dir, 'data')))).toBe(2);
    });

    test('a link planted in the staged tree is refused by the swap before anything moves', async () => {
        const dir = install();
        const staged = await stage(dir, basename(fullArchive));
        expect(staged.code).toBe(0);
        symlinkSync('/etc', join(dir, 'data/.restoring/data/home', alice.id, 'evil'));
        const result = await swap(dir);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('evil');
        expect(readFileSync(join(dir, 'data/home/old/notes.txt'), 'utf8')).toBe('kept aside\n');
        expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe(RELEASE_ENV);
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
        expect(asideDirs(dir)).toEqual([]);
    });

    test('a setuid file in the staged tree is refused by the swap before anything moves', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        chmodSync(join(dir, 'data/.restoring/data/home', alice.id, 'settings.json'), 0o4755);
        const result = await swap(dir);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('setuid');
        expect(readFileSync(join(dir, 'data/home/old/notes.txt'), 'utf8')).toBe('kept aside\n');
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
        expect(asideDirs(dir)).toEqual([]);
    });

    test('a fifo in the staged tree is dropped, not refused', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        expect(Bun.spawnSync(['mkfifo', join(dir, 'data/.restoring/data/home', alice.id, 'pipe')]).exitCode).toBe(0);
        const result = await swap(dir);
        expect(result.code).toBe(0);
        expect(existsSync(join(homeDirOf(dir, alice.id), 'pipe'))).toBe(false);
    });

    test('an archive without .env.production keeps the current one', async () => {
        const dir = install();
        const crafted = await craft(fullArchive, {
            drop: (name) => name === '.env.production',
            manifest: (m) => ({ ...m, envFile: false }),
        });
        await stageAndSwap(dir, crafted);
        expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe(RELEASE_ENV);
        expect(readdirSync(dir).filter((name) => name.startsWith('.env.production.pre-restore-'))).toEqual([]);
        expect(existsSync(join(homeDirOf(dir, alice.id), 'mounts'))).toBe(true);
    });

    test('an archive without the DKIM key keeps the current one', async () => {
        const dir = install();
        mkdirSync(join(dir, 'data/dkim'));
        writeFileSync(join(dir, 'data/dkim/eigen.private'), 'the key here');
        const crafted = await craft(fullArchive, {
            drop: (name) => name.startsWith('dkim/'),
            manifest: (m) => ({ ...m, dkim: false }),
        });
        await stageAndSwap(dir, crafted);
        expect(readFileSync(join(dir, 'data/dkim/eigen.private'), 'utf8')).toBe('the key here');
    });

    test('an archive without the TLS certificate keeps the current one', async () => {
        const dir = install();
        mkdirSync(join(dir, 'data/certs'));
        writeFileSync(join(dir, 'data/certs/cert.pem'), 'the certificate here');
        writeFileSync(join(dir, 'data/certs/key.pem'), 'the key here');
        const crafted = await craft(fullArchive, {
            drop: (name) => name.startsWith('certs/'),
            manifest: (m) => ({ ...m, certs: false }),
        });
        chmodSync(join(dir, 'data/certs/cert.pem'), 0o644);
        chmodSync(join(dir, 'data/certs/key.pem'), 0o640);
        chmodSync(join(dir, 'data/certs'), 0o755);
        await stageAndSwap(dir, crafted);
        expect(readFileSync(join(dir, 'data/certs/cert.pem'), 'utf8')).toBe('the certificate here');
        expect(readFileSync(join(dir, 'data/certs/key.pem'), 'utf8')).toBe('the key here');
        // As the mail containers left them, owners too, which only a run as root can show.
        expect(modeOf(join(dir, 'data/certs/cert.pem'))).toBe(0o644);
        expect(modeOf(join(dir, 'data/certs/key.pem'))).toBe(0o640);
        expect(modeOf(join(dir, 'data/certs'))).toBe(0o755);
        expect(existsSync(join(dir, INSTALL_COPIES))).toBe(false);
    });

    test('the DKIM key and TLS certificate an archive brings keep the modes the mail containers gave the ones here', async () => {
        const dir = install();
        mkdirSync(join(dir, 'data/certs'), { mode: 0o755 });
        writeFileSync(join(dir, 'data/certs/cert.pem'), 'the certificate here', { mode: 0o644 });
        writeFileSync(join(dir, 'data/certs/key.pem'), 'the key here', { mode: 0o640 });
        mkdirSync(join(dir, 'data/dkim'), { mode: 0o755 });
        writeFileSync(join(dir, 'data/dkim/eigen.private'), 'the key here', { mode: 0o640 });
        // A setuid bit here is not carried over.
        chmodSync(join(dir, 'data/certs/cert.pem'), 0o4644);
        await stageAndSwap(dir, basename(fullArchive));
        expect(readFileSync(join(dir, 'data/certs/key.pem'), 'utf8')).toBe(TLS_KEY);
        expect(readFileSync(join(dir, 'data/dkim/eigen.private'), 'utf8')).toBe(DKIM_KEY);
        expect(modeOf(join(dir, 'data/certs/cert.pem'))).toBe(0o644);
        expect(modeOf(join(dir, 'data/certs/key.pem'))).toBe(0o640);
        expect(modeOf(join(dir, 'data/dkim/eigen.private'))).toBe(0o640);
        // A file only the archive holds keeps the mode the stage gave it.
        expect(modeOf(join(dir, 'data/dkim/eigen.txt'))).toBe(0o600);
    });

    // Docker Desktop shows every file of a bind mount as the reading container's user, root in the swap, so a file
    // the stage wrote may not show its uid. Only root can give a file another owner, so this swap believes it is root,
    // is shown the other owner, and what it gives away is printed.
    test('a staged DKIM key that shows another owner than the stage is still swapped in', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        const swapped = await restoreCli(dir, ['--swap'], {
            preamble: [
                `import { spyOn } from 'bun:test';`,
                `import * as fs from 'node:fs';`,
                'process.getuid = () => 0;',
                'const lstat = fs.lstatSync;',
                `spyOn(fs, 'lstatSync').mockImplementation((path, options) => { const stat = lstat(path, options); if (stat && String(path) === 'data/.restoring/data/dkim/eigen.txt') stat.uid = 4321; return stat; });`,
                `spyOn(fs, 'chownSync').mockImplementation((path, uid) => console.log('given: ' + path + ' to ' + uid));`,
            ],
        });
        expect(swapped.stderr).toBe('');
        expect(swapped.code).toBe(0);
        expect(readFileSync(join(dir, 'data/dkim/eigen.private'), 'utf8')).toBe(DKIM_KEY);
        // With no file here to take after, it keeps the owner it showed.
        expect(swapped.stdout).toMatch(/^given: \S*dkim\S*\/eigen\.txt to 4321$/m);
    });

    test.each([
        {
            what: 'a setuid file',
            plant: (certs: string) => {
                writeFileSync(join(certs, 'key.pem'), 'run me');
                chmodSync(join(certs, 'key.pem'), 0o4755);
            },
            said: 'data/certs/key.pem is setuid',
        },
        {
            what: 'a link',
            plant: (certs: string) => symlinkSync('/etc/passwd', join(certs, 'key.pem')),
            said: 'data/certs/key.pem is a link',
        },
        // A hard link shows the owner and mode of the file it shares, such as a root-only key, and root would copy
        // that file's bytes under the mode of the one it replaces.
        {
            what: 'a hard link',
            plant: (certs: string) =>
                linkSync(join(dirname(dirname(certs)), '.env.production'), join(certs, 'key.pem')),
            said: 'data/certs/key.pem is a hard link',
        },
        // Root reads a file whole, so a planted huge one could run the swap out of memory.
        {
            what: 'a huge file',
            plant: (certs: string) => writeFileSync(join(certs, 'key.pem'), Buffer.alloc(1024 * 1024 + 1)),
            said: 'data/certs/key.pem is bigger than a key or a certificate',
        },
        // Planted entries by the thousand could keep root busy for minutes.
        {
            what: 'a thousand files',
            plant: (certs: string) => {
                for (let i = 0; i < 1000; i++) writeFileSync(join(certs, `planted-${i}`), '');
            },
            said: 'is past the 1000 entries root copies',
        },
    ])('root copies only files and folders of the TLS certificate here, and refuses $what', async ({ plant, said }) => {
        const crafted = await craft(fullArchive, {
            drop: (name) => name.startsWith('certs/'),
            manifest: (m) => ({ ...m, certs: false }),
        });
        const dir = install();
        mkdirSync(join(dir, 'data/certs'));
        writeFileSync(join(dir, 'data/certs/cert.pem'), 'the certificate here');
        plant(join(dir, 'data/certs'));
        expect((await stage(dir, crafted)).code).toBe(0);
        const result = await swap(dir);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain(said);
        expect(readFileSync(join(dir, 'data/home/old/notes.txt'), 'utf8')).toBe('kept aside\n');
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
        expect(existsSync(join(dir, INSTALL_COPIES))).toBe(false);
        expect(asideDirs(dir)).toEqual([]);
    });

    test('with mail off, by the .env.production of the archive or, without one, of this install, the stage says nothing of DKIM or mail TLS', async () => {
        const mailOff = join(scratch('restore-mail-off-'), 'mail-off.env');
        writeFileSync(mailOff, `${ARCHIVED_ENV}MAIL_ENABLED=0\n`);
        const noMail = { drop: (name: string) => name.startsWith('dkim/') || name.startsWith('certs/') };
        const fields = (m: Omit<ServerArchiveManifest, 'entries'>) => ({ ...m, dkim: false, certs: false });
        const ofMailOff = await craft(fullArchive, {
            ...noMail,
            replace: { '.env.production': mailOff },
            manifest: fields,
        });
        const withoutEnv = await craft(fullArchive, {
            drop: (name) => noMail.drop(name) || name === '.env.production',
            manifest: (m) => ({ ...fields(m), envFile: false }),
        });
        for (const [archive, env] of [
            [ofMailOff, RELEASE_ENV],
            [withoutEnv, `${RELEASE_ENV}MAIL_ENABLED=0\n`],
        ]) {
            const dir = install(env);
            const staged = await stage(dir, archive);
            expect(staged.code).toBe(0);
            expect(staged.stdout).toContain(`A full archive of Eigen ${pkg.version}`);
            expect(staged.stdout).not.toContain('DKIM');
            expect(staged.stdout).not.toContain('mail TLS');
        }
        const mailOn = await stage(install(), basename(fullArchive));
        expect(mailOn.stdout).toContain('The DKIM key from the archive');
        expect(mailOn.stdout).toContain('The mail TLS certificate from the archive');
    });

    test('a stale data/.restoring is wiped before the stage', async () => {
        const dir = install();
        mkdirSync(join(dir, 'data/.restoring/data/home/stale'), { recursive: true });
        writeFileSync(join(dir, 'data/.restoring/data/home/stale/left.txt'), 'from a run that died');
        await stageAndSwap(dir, basename(fullArchive));
        expect(existsSync(join(dir, 'data/home/stale'))).toBe(false);
    });

    test('--staged prints the staged version and the images its .env.production pins', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        const result = await restoreCli(dir, ['--staged']);
        expect(result.code).toBe(0);
        expect(result.stdout.trim().split('\n')).toEqual([
            `version=${pkg.version}`,
            'EIGEN_VERSION=0.3.1',
            'EIGEN_API_IMAGE=ghcr.io/eigen-is/eigen/api@sha256:abc',
        ]);
    });

    // The launcher runs --staged before it stops Eigen: a swap that cannot rename is refused there.
    test('--staged refuses a data/ that is a link, or a staged tree on another disk, as the swap would', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        const elsewhere = await restoreCli(dir, ['--staged'], {
            preamble: [
                `import { spyOn } from 'bun:test';`,
                `import * as fs from 'node:fs';`,
                'const lstat = fs.lstatSync;',
                `spyOn(fs, 'lstatSync').mockImplementation((path, options) => { const stat = lstat(path, options); if (stat && String(path).startsWith('data/.restoring')) stat.dev += 1; return stat; });`,
            ],
        });
        expect(elsewhere.code).toBe(1);
        expect(elsewhere.stderr).toContain('is on another disk than data');
        renameSync(join(dir, 'data'), join(dir, 'data-real'));
        symlinkSync('data-real', join(dir, 'data'));
        const linked = await restoreCli(dir, ['--staged']);
        expect(linked.code).toBe(1);
        expect(linked.stderr).toContain('Restore needs data/ as a folder inside the install folder.');
    });

    test('a Full swap is refused before its marker where data/.restoring sits on another disk', async () => {
        const dir = install();
        // Without .env.production, only data/ and the staged tree move: nothing else names that disk.
        const crafted = await craft(fullArchive, {
            drop: (name) => name === '.env.production',
            manifest: (m) => ({ ...m, envFile: false }),
        });
        expect((await stage(dir, crafted)).code).toBe(0);
        const result = await restoreCli(dir, ['--swap'], {
            preamble: [
                `import { spyOn } from 'bun:test';`,
                `import * as fs from 'node:fs';`,
                'const lstat = fs.lstatSync;',
                `spyOn(fs, 'lstatSync').mockImplementation((path, options) => { const stat = lstat(path, options); if (stat && String(path).startsWith('data/.restoring')) stat.dev += 1; return stat; });`,
            ],
        });
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('another disk');
        expect(readFileSync(join(dir, 'data/home/old/notes.txt'), 'utf8')).toBe('kept aside\n');
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
        expect(asideDirs(dir)).toEqual([]);
    });

    test('an archive that calls itself full-s3 around full homes is refused before anything moves', async () => {
        const dir = install();
        const lying = await craft(fullArchive, { manifest: (m) => ({ ...m, level: 'full-s3' }) });
        const result = await stage(dir, lying);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('a full capture in a full-s3 archive');
        expectUntouched(dir);
    });

    test('a trash that cannot be dated names its home', async () => {
        const dir = install();
        const replace = await editedMember(fullArchive, alice.id, (folder) => {
            for (const metadata of new Bun.Glob(`home/mounts/*/${PATHS.DRIVE.METADATA_DB}`).scanSync(folder)) {
                const db = new Database(join(folder, metadata));
                try {
                    db.run(
                        "CREATE TRIGGER no_redate BEFORE UPDATE OF trashedAt ON paths BEGIN SELECT RAISE(ABORT, 'no redate'); END",
                    );
                } finally {
                    db.close();
                }
            }
        });
        const result = await stage(dir, await craft(fullArchive, { replace }));
        expect(result.code).toBe(1);
        expect(result.stderr).toContain(`the trash of ${alice.name} cannot be dated: no redate`);
        expectUntouched(dir);
    });

    test('a stage the data disk has no room for is refused before anything is unpacked', async () => {
        const dir = install();
        const result = await restoreCli(dir, [basename(fullArchive), '--stage', '--yes'], {
            preamble: [
                `import { spyOn } from 'bun:test';`,
                `import * as fs from 'node:fs';`,
                `spyOn(fs, 'statfsSync').mockImplementation(() => ({ bavail: 1, bsize: 4096 }));`,
            ],
        });
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('4.00 KB free');
        expectUntouched(dir);
    });

    test('the stage counts each member once at the bytes it declares, since it moves what it unpacks', async () => {
        const read = await readServerManifest(fullArchive);
        const { manifest } = read;
        const members = new Map(read.members.map((member) => [member.name, member]));
        const inner = [SERVER_ARCHIVE_SERVER_MEMBER, ...manifest.homes.flatMap((home) => home.member ?? [])];
        let declared = 0;
        for (const name of inner)
            declared += (await readArtifactManifest(present(members.get(name), name))).counts.bytes;
        const copied = manifest.entries.filter((entry) => !inner.includes(entry.path));
        declared += copied.reduce((sum, entry) => sum + entry.bytes, 0);

        const needed = await stageBytesNeeded({ name: basename(fullArchive), manifest, members });
        expect(needed).toBe(withUnpackSlack(declared));
    });

    test('./eigen restore --stage reads each member manifest once', async () => {
        const read = await readServerManifest(fullArchive);
        const inner = 1 + read.manifest.homes.filter((home) => home.member).length;
        const archive = join(import.meta.dir, '../../lib/backup/archive.ts');
        const result = await restoreCli(install(), [basename(fullArchive), '--stage', '--yes'], {
            preamble: [
                `import { spyOn } from 'bun:test';`,
                `const archive = await import(${JSON.stringify(archive)});`,
                `const spy = spyOn(archive, 'readArtifactManifest');`,
                `process.on('exit', () => console.log('manifest reads: ' + spy.mock.calls.length));`,
            ],
        });
        expect(result.code).toBe(0);
        expect(result.stdout).toContain(`manifest reads: ${inner}`);
    });

    test('a stage while another stages is refused and leaves its tree alone', async () => {
        const dir = install();
        mkdirSync(join(dir, 'data/.restoring/data'), { recursive: true });
        writeFileSync(join(dir, 'data/.restoring/data/half.txt'), 'the other stage');
        const other = present(lockDataDir(join(dir, 'data/.restoring/stage.lock')), 'the stage lock');
        try {
            const result = await stage(dir, basename(fullArchive));
            expect(result.code).toBe(1);
            expect(result.stderr).toContain('Another restore is staging');
            expect(readFileSync(join(dir, 'data/.restoring/data/half.txt'), 'utf8')).toBe('the other stage');
        } finally {
            other.close();
        }
    });

    // The API holds the data lock while it runs, so a swap would replace data/ under its open databases.
    test('a swap while Eigen holds data/ is refused before anything moves', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        const api = present(lockDataDir(join(dir, 'data/server', DATA_LOCK_FILE)), 'the data lock');
        try {
            const result = await swap(dir);
            expect(result.code).toBe(1);
            expect(result.stderr).toBe(
                '■  data/ is in use by Eigen or by another restore.\n└  Wait for it to finish, then run ./eigen restore again.\n',
            );
            expect(readFileSync(join(dir, 'data/home/old/notes.txt'), 'utf8')).toBe('kept aside\n');
            expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
            expect(asideDirs(dir)).toEqual([]);
        } finally {
            api.close();
        }
        expect((await swap(dir)).code).toBe(0);
    });

    test('a second swap while one runs is refused before anything moves', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        const other = present(lockDataDir(join(dir, SWAP_LOCK)), 'the swap lock');
        try {
            const result = await swap(dir);
            expect(result.code).toBe(1);
            expect(result.stderr).toContain('Another restore is swapping');
            expect(readFileSync(join(dir, 'data/home/old/notes.txt'), 'utf8')).toBe('kept aside\n');
            expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
            expect(asideDirs(dir)).toEqual([]);
        } finally {
            other.close();
        }
        expect((await swap(dir)).code).toBe(0);
    });

    test('a swap is refused when nothing is staged', async () => {
        const dir = install();
        const result = await swap(dir);
        expect(result.code).toBe(1);
        expectUntouched(dir);
    });
});

describe('restore --check-data, which a rollback runs first with the build it goes back to', () => {
    function bumpSchema(file: string, by: number): void {
        const db = new Database(file, { readwrite: true, create: false });
        try {
            db.run('UPDATE __schema_version SET version = version + ? WHERE id = 1', [by]);
        } finally {
            db.close();
        }
    }

    test('passes on data this build opens, refuses a database of a newer schema in any kind of home or the server, or a damaged users3.db, as one it cannot open, and a database it may not read as no verdict', async () => {
        const dir = install();
        await stageAndSwap(dir, basename(fullArchive));
        const aside = asideDirs(dir);
        const passed = await restoreCli(dir, ['--check-data', '--yes']);
        expect(passed.stderr).toBe('');
        expect(passed.code).toBe(0);
        expect(passed.stdout).toContain('This build opens every database in data/');
        // One line per home, so a large server is not silent for minutes.
        const progress = passed.stdout.split('\n').filter((line) => / home \d+ of \d+: data\//.test(line));
        const homes = (await readServerManifest(fullArchive)).manifest.homes.filter((home) => home.member).length;
        expect(progress).toHaveLength(homes);
        expect(progress.at(-1)).toContain(`home ${homes} of ${homes}: `);
        expect(passed.stdout).toContain(`: ${relative(dir, homeDirOf(dir, realShape.user.id))}\n`);
        // Without --yes it asks, and a no is the launcher's sign to change nothing.
        const declined = await restoreCli(dir, ['--check-data'], { input: 'n\n' });
        expect(declined.code).toBe(DECLINED);
        expect(declined.stdout).toContain('keeping the data as it is?');

        for (const file of [
            join(homeDirOf(dir, realShape.user.id), 'mounts/default/metadata.db'),
            join(homeDirOf(dir, teamOwner), PATHS.DRIVE.SHARED_DB),
            join(dir, 'data/server', SERVER_DATABASES.shares),
        ]) {
            bumpSchema(file, 1);
            const refused = await restoreCli(dir, ['--check-data', '--yes']);
            expect(refused.code).toBe(CANNOT_OPEN);
            expect(refused.stderr).toContain(`${relative(dir, file)} is at`);
            expect(refused.stderr).toContain('newer than this server');
            bumpSchema(file, -1);
        }
        // An org's and a guest's home count as a user's does.
        for (const kind of [ORG_HOMES_DIR, GUEST_HOMES_DIR]) {
            const home = join(dir, 'data', kind, 'copy');
            cpSync(homeDirOf(dir, realShape.user.id), home, { recursive: true });
            bumpSchema(join(home, 'mounts/default/metadata.db'), 1);
            const refused = await restoreCli(dir, ['--check-data', '--yes']);
            expect(refused.code).toBe(CANNOT_OPEN);
            expect(refused.stderr).toContain(`data/${kind}/copy/mounts/default/metadata.db is at`);
            rmSync(home, { recursive: true });
        }
        // The folder a killed per-home restore staged beside the homes is no home, whatever it holds.
        const staged = join(dirname(homeDirOf(dir, realShape.user.id)), '.restore-killed');
        cpSync(homeDirOf(dir, realShape.user.id), staged, { recursive: true });
        bumpSchema(join(staged, 'mounts/default/metadata.db'), 1);
        expect((await restoreCli(dir, ['--check-data', '--yes'])).code).toBe(0);
        rmSync(staged, { recursive: true });
        // users3.db has no schema version, so a damaged one is what refuses.
        const users = join(dir, 'data/server', SERVER_DATABASES.users);
        const intact = readFileSync(users);
        writeFileSync(users, Buffer.alloc(intact.length, 'x'));
        const damaged = await restoreCli(dir, ['--check-data', '--yes']);
        expect(damaged.code).toBe(CANNOT_OPEN);
        expect(damaged.stderr).toContain(`${relative(dir, users)} is damaged`);
        // The launcher says what to do next, so the CLI does not.
        expect(damaged.stderr).not.toContain('└');
        writeFileSync(users, intact);
        // A database it may not read says nothing of the data, so the rollback must not take it for one this
        // build cannot open and put the backup back.
        for (const file of [users, join(homeDirOf(dir, realShape.user.id), 'mounts/default/metadata.db')]) {
            chmodSync(file, 0);
            const unread = await restoreCli(dir, ['--check-data', '--yes']);
            chmodSync(file, 0o644);
            expect(unread.code).toBe(1);
            expect(unread.stderr).toBe('■  unable to open database file.\n');
        }
        // Nothing it reads is staged or moved.
        expect(existsSync(join(dir, 'data/.restoring'))).toBe(false);
        expect(asideDirs(dir)).toEqual(aside);
    });

    test('with --since, checks only the databases changed since then, a -wal counting as a change', async () => {
        const dir = install();
        await stageAndSwap(dir, basename(fullArchive));
        const metadata = join(homeDirOf(dir, realShape.user.id), 'mounts/default/metadata.db');
        const shares = join(dir, 'data/server', SERVER_DATABASES.shares);
        const users = join(dir, 'data/server', SERVER_DATABASES.users);
        const intact = readFileSync(users);
        bumpSchema(metadata, 1);
        bumpSchema(shares, 1);
        writeFileSync(users, Buffer.alloc(intact.length, 'x'));
        // A millisecond after every change above, and long before the ones below, which a run of the CLI precedes.
        const since = Date.now() + 1;
        const sinceArgs = ['--check-data', '--yes', '--since', String(since)];
        // Written before the first check began, so that check passed them.
        const unchanged = await restoreCli(dir, sinceArgs);
        expect(unchanged.stderr).toBe('');
        expect(unchanged.code).toBe(0);
        expect((await restoreCli(dir, ['--check-data', '--yes'])).code).toBe(CANNOT_OPEN);
        for (const [file, said] of [
            [metadata, 'is at'],
            [shares, 'is at'],
            [users, 'is damaged'],
        ] as const) {
            writeFileSync(`${file}-wal`, '');
            const changed = await restoreCli(dir, sinceArgs);
            expect(changed.code).toBe(CANNOT_OPEN);
            expect(changed.stderr).toContain(`${relative(dir, file)} ${said}`);
            rmSync(`${file}-wal`);
            if (file === users) writeFileSync(users, intact);
            else bumpSchema(file, -1);
        }
        expect((await restoreCli(dir, sinceArgs)).code).toBe(0);
        // A time that is not one, or one for another mode, is a usage error.
        for (const args of [
            ['--check-data', '--since', 'soon'],
            [basename(fullArchive), '--stage', '--since', String(since)],
        ]) {
            const refused = await restoreCli(dir, args);
            expect(refused.code).toBe(2);
            expect(refused.stderr).toContain('--since');
        }
    });

    test('with --since, checks a home that a restore renamed or unpacked into place, whose files keep their old times', async () => {
        const dir = install();
        const homes = join(dir, 'data/home');
        // A database this build cannot open: one from a newer mail schema.
        const newerMail = (file: string) => {
            mkdirSync(dirname(file), { recursive: true });
            const db = new Database(file);
            db.run('CREATE TABLE __schema_version (id INTEGER PRIMARY KEY, version INTEGER)');
            db.run('INSERT INTO __schema_version VALUES (1, ?)', [MAIL_DB_CONFIG.currentVersion + 1]);
            db.close();
        };
        // u1 holds no database, and its safety copy holds the newer one. No check opens a safety copy.
        mkdirSync(join(homes, 'u1'));
        writeFileSync(join(homes, 'u1', PATHS.SETTINGS), '{}');
        newerMail(join(homes, 'u1.pre-restore-20261103-100000', PATHS.MAIL.DB));
        // An archive of a mail folder with the newer database, and u2's own empty mail folder to unpack it in.
        const source = join(scratch('restore-since-source-'), PATHS.MAIL.ROOT);
        newerMail(join(source, 'mail.db'));
        const archive = join(scratch('restore-since-archive-'), 'mail.tar.zst');
        await packFolder(source, archive);
        mkdirSync(join(homes, 'u2', PATHS.MAIL.ROOT), { recursive: true });
        // The launcher takes the time before its first check, which passes.
        const since = Date.now() + 1;
        const sinceArgs = ['--check-data', '--yes', '--since', String(since)];
        expect((await restoreCli(dir, ['--check-data', '--yes'])).code).toBe(0);
        expect((await restoreCli(dir, sinceArgs)).code).toBe(0);

        // Restore this copy: two renames. The database in the copy keeps both its times, only the folder changes.
        renameSync(join(homes, 'u1'), join(homes, 'u1.pre-restore-20261103-110000'));
        renameSync(join(homes, 'u1.pre-restore-20261103-100000'), join(homes, 'u1'));
        expect(statSync(join(homes, 'u1', PATHS.MAIL.DB)).ctimeMs).toBeLessThan(since);
        const renamed = await restoreCli(dir, sinceArgs);
        expect(renamed.code).toBe(CANNOT_OPEN);
        expect(renamed.stderr).toContain(`data/home/u1/${PATHS.MAIL.DB} is at`);
        renameSync(join(homes, 'u1'), join(homes, 'u1.pre-restore-20261103-120000'));
        renameSync(join(homes, 'u1.pre-restore-20261103-110000'), join(homes, 'u1'));
        expect((await restoreCli(dir, sinceArgs)).code).toBe(0);

        // An unpack writes each file's mtime back from the archive, so only the file's ctime is new.
        const unpackedTo = scratch('restore-since-unpack-');
        await archiveModule.extractArtifact(archive, unpackedTo);
        renameSync(join(unpackedTo, PATHS.MAIL.ROOT, 'mail.db'), join(homes, 'u2', PATHS.MAIL.DB));
        expect(statSync(join(homes, 'u2', PATHS.MAIL.DB)).mtimeMs).toBeLessThan(since);
        const unpacked = await restoreCli(dir, sinceArgs);
        expect(unpacked.code).toBe(CANNOT_OPEN);
        expect(unpacked.stderr).toContain(`data/home/u2/${PATHS.MAIL.DB} is at`);
    });

    test('waits out a sign-in that holds users3.db, rather than calling it damaged', async () => {
        const dir = install();
        const users = join(dir, 'data/server', SERVER_DATABASES.users);
        const db = new Database(users);
        db.run('CREATE TABLE user (id TEXT PRIMARY KEY)');
        db.close();
        const lock = await holdLock(users);
        // Written as the check prepares its quick_check of users3.db, which then waits on the lock until it goes.
        const marker = join(dir, 'in-quick-check');
        const checking = restoreCli(dir, ['--check-data', '--yes'], {
            preamble: [
                `import { Database } from 'bun:sqlite';`,
                `import { writeFileSync } from 'node:fs';`,
                `import { resolve } from 'node:path';`,
                'const query = Database.prototype.query;',
                `Database.prototype.query = function (sql) { if (sql === 'PRAGMA quick_check' && resolve(this.filename) === ${JSON.stringify(users)}) writeFileSync(${JSON.stringify(marker)}, ''); return query.call(this, sql); };`,
            ],
        });
        await eventually(async () => existsSync(marker), 'the check to reach users3.db');
        expect(await lock.release()).toBe(0);
        const checked = await checking;
        expect(checked.stderr).toBe('');
        expect(checked.code).toBe(0);
    });
});

describe('restore --env, the first step on a fresh machine', () => {
    function fresh(): string {
        return scratch('restore-fresh-');
    }

    test("writes the archive's .env.production into an empty folder, mode 0600, and nothing else", async () => {
        const dir = fresh();
        const result = await restoreCli(dir, [fullArchive, '--env']);
        expect(result.stderr).toBe('');
        expect(result.code).toBe(0);
        expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe(ARCHIVED_ENV);
        expect(statSync(join(dir, '.env.production')).mode & 0o777).toBe(0o600);
        expect(readdirSync(dir)).toEqual(['.env.production']);
    });

    test('refuses a folder that has a .env.production, an archive without one, and one of a local build', async () => {
        const here = fresh();
        writeFileSync(join(here, '.env.production'), RELEASE_ENV);
        const kept = await restoreCli(here, [fullArchive, '--env']);
        expect(kept.code).toBe(1);
        expect(kept.stderr).toContain('This folder has a .env.production already.');
        expect(readFileSync(join(here, '.env.production'), 'utf8')).toBe(RELEASE_ENV);

        const without = await craft(fullArchive, {
            drop: (name) => name === '.env.production',
            manifest: (m) => ({ ...m, envFile: false }),
        });
        const local = join(scratch('restore-local-env-'), 'local.env');
        writeFileSync(local, 'DOMAIN=archived.example.org\n');
        const ofLocal = await craft(fullArchive, { replace: { '.env.production': local } });
        for (const [archive, message] of [
            [without, 'holds no .env.production'],
            [ofLocal, 'is an archive of a local build'],
        ]) {
            const dir = fresh();
            const result = await restoreCli(dir, [archive, '--env']);
            expect(result.code).toBe(1);
            expect(result.stderr).toContain(message);
            expect(readdirSync(dir)).toEqual([]);
        }
    });

    test('refuses a damaged archive before it writes anything', async () => {
        const dir = fresh();
        const cut = join(scratch('restore-cut-'), basename(fullArchive));
        writeFileSync(cut, readFileSync(fullArchive).subarray(0, 4096));
        const result = await restoreCli(dir, [cut, '--env']);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('is not a whole Eigen server archive');
        expect(readdirSync(dir)).toEqual([]);
    });

    // A copy of the full archive with one byte of `member` changed, its size and the manifest as they were.
    async function damaged(member: string): Promise<string> {
        const { members } = await readServerManifest(fullArchive);
        const { offset } = memberOf(members, member);
        const bytes = readFileSync(fullArchive);
        bytes[offset] ^= 0xff;
        const copy = join(scratch('restore-damaged-'), basename(fullArchive));
        writeFileSync(copy, bytes);
        return copy;
    }

    test('checks the .env.production it takes against the manifest, and leaves the other members to the stage', async () => {
        const refused = fresh();
        const result = await restoreCli(refused, [await damaged('.env.production'), '--env']);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('.env.production: sha256 does not match the manifest');
        expect(readdirSync(refused)).toEqual([]);

        const taken = fresh();
        const elsewhere = await restoreCli(taken, [await damaged(SERVER_ARCHIVE_SERVER_MEMBER), '--env']);
        expect(elsewhere.stderr).toBe('');
        expect(elsewhere.code).toBe(0);
        expect(readFileSync(join(taken, '.env.production'), 'utf8')).toBe(ARCHIVED_ENV);
    });
});

describe('an interrupted swap', () => {
    test('one that died after its first rename is finished by the next --swap', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        // The first rename moves the current .env.production aside; the second, out of data/.restoring, fails.
        chmodSync(join(dir, 'data/.restoring'), 0o500);
        const broken = await swap(dir);
        chmodSync(join(dir, 'data/.restoring'), 0o700);
        expect(broken.code).toBe(1);
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(true);
        expect(existsSync(join(dir, '.env.production'))).toBe(false);

        const finished = await swap(dir);
        expect(finished.stderr).toBe('');
        expect(finished.code).toBe(0);
        expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe(ARCHIVED_ENV);
        expect(existsSync(join(homeDirOf(dir, alice.id), 'mounts'))).toBe(true);
        expect(readFileSync(join(dir, asideDirs(dir)[0], 'home/old/notes.txt'), 'utf8')).toBe('kept aside\n');
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
    });

    test('one cut off after its last rename finishes without moving anything back', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        // The last step takes the staged tree's leftovers away; a folder it cannot empty stops it there.
        mkdirSync(join(dir, 'data/.restoring/stuck'));
        writeFileSync(join(dir, 'data/.restoring/stuck/file'), '');
        chmodSync(join(dir, 'data/.restoring/stuck'), 0o500);
        const broken = await swap(dir);
        const [aside] = asideDirs(dir);
        chmodSync(join(dir, aside, '.restoring/stuck'), 0o700);
        expect(broken.code).toBe(1);
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(true);

        const finished = await swap(dir);
        expect(finished.stderr).toBe('');
        expect(finished.code).toBe(0);
        expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe(ARCHIVED_ENV);
        expect(existsSync(join(homeDirOf(dir, alice.id), 'mounts'))).toBe(true);
        expect(readFileSync(join(dir, aside, 'home/old/notes.txt'), 'utf8')).toBe('kept aside\n');
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
    });

    test('one cut off before its marker goes, on a new machine, keeps data/ and .env.production in place', async () => {
        const dir = scratch('restore-new-machine-');
        mkdirSync(join(dir, 'data'));
        mkdirSync(join(dir, '.eigen'));
        writeFileSync(join(dir, '.env.production'), ARCHIVED_ENV, { mode: 0o600 });
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        const broken = await restoreCli(dir, ['--swap'], {
            preamble: [
                `import { spyOn } from 'bun:test';`,
                `import * as fs from 'node:fs';`,
                'const rm = fs.rmSync;',
                `spyOn(fs, 'rmSync').mockImplementation((path, options) => { if (String(path) === ${JSON.stringify(SWAP_MARKER)}) process.exit(9); return rm(path, options); });`,
            ],
        });
        expect(broken.code).toBe(9);
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(true);

        const finished = await swap(dir);
        expect(finished.stderr).toBe('');
        expect(finished.code).toBe(0);
        expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe(ARCHIVED_ENV);
        expect(existsSync(join(homeDirOf(dir, alice.id), 'mounts'))).toBe(true);
        expect(readdirSync(dir).filter((name) => name.includes('.pre-restore-'))).toEqual([]);
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
    });

    test('one that cannot go on names the half-done state and keeps its marker', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        chmodSync(join(dir, 'data/.restoring'), 0o500);
        expect((await swap(dir)).code).toBe(1);
        chmodSync(join(dir, 'data/.restoring'), 0o700);
        rmSync(join(dir, 'data/.restoring/.env.production'));

        const result = await swap(dir);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('data/.restoring/.env.production');
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(true);
        expect(readFileSync(join(dir, 'data/home/old/notes.txt'), 'utf8')).toBe('kept aside\n');
    });

    test('a stage record cut off mid-write or of another shape reads as nothing staged, not a stack', async () => {
        const dir = install();
        mkdirSync(join(dir, 'data/.restoring'));
        for (const record of ['{"archive": "cut of', JSON.stringify({ archive: 'another-build', level: 'all' })]) {
            writeFileSync(join(dir, 'data/.restoring/staged.json'), record);
            for (const [flag, said] of [
                ['--swap', 'Nothing is staged to swap in'],
                ['--staged', 'Nothing is staged.'],
            ]) {
                const result = await restoreCli(dir, [flag]);
                expect(result.code).toBe(1);
                expect(result.stderr).toContain(said);
                expect(result.stderr).not.toContain('SyntaxError');
            }
        }
    });

    test('a marker that does not parse is refused with what to do, not a stack', async () => {
        const dir = install();
        writeFileSync(join(dir, SWAP_MARKER), '{"archive": "cut of');
        const result = await swap(dir);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('does not read as a swap');
        expect(result.stderr).not.toContain('SyntaxError');
    });

    test('a marker of another shape is refused with what to do, not a stack', async () => {
        const dir = install();
        for (const marker of [
            { archive: 'another-build', steps: [] },
            { archive: 'another-build', renames: [] },
        ]) {
            writeFileSync(join(dir, SWAP_MARKER), JSON.stringify(marker));
            const result = await swap(dir);
            expect(result.code).toBe(1);
            expect(result.stderr).toContain('does not read as a swap');
            expect(result.stderr).not.toContain('TypeError');
        }
    });
});

// The s3 mount of the install in `dir`, started as its Eigen would. `stop` closes its queue and its metadata.db.
async function startS3Mount(dir: string, storage: FaultStorage): Promise<{ mount: Mount; stop: () => Promise<void> }> {
    const homeDir = homeDirOf(dir, s3User.id);
    const databases: { close: () => Promise<void> }[] = [];
    const getLocalDatabase: GetLocalDatabase = async (config, relativePath) => {
        const db = await createGetLocalDatabase(homeDir)(config, relativePath);
        databases.push(db);
        return db;
    };
    const mount = await openFaultMount(s3User.id, homeDir, createS3MountConfig(S3_MOUNT_ID), getLocalDatabase, {
        storage,
    });
    await mount.init();
    const stop = async () => {
        await mount.closeAllDatabases();
        for (const db of databases) await db.close();
    };
    return { mount, stop };
}

const ALREADY_UPLOADED = '1 pending upload(s) in the archive are not replayed: data/ here already uploaded them';

// Each describe runs for both ways an archive carries a pending upload: in staging/, or among the files.
for (const [what, archive] of [
    ['staged uploads of an s3 mount', () => fullArchive],
    ['an archive with the files of an s3 mount, restored without them', () => fullS3Archive],
] as const) {
    describe(what, () => {
        test('an upload that lands after the stage keeps its newer bytes in the bucket', async () => {
            const dir = install();
            const mountDir = join('mounts', S3_MOUNT_ID);
            const liveHome = (await getHome(s3User.id)).homeDir;
            cpSync(join(liveHome, mountDir), join(homeDirOf(dir, s3User.id), mountDir), { recursive: true });
            const bucket = new FaultStorage(new LocalStorage(scratch('restore-bucket-')));
            bucket.parkWrites = true;
            const live = await startS3Mount(dir, bucket);
            const queue = present(live.mount.uploadQueue, 'the upload queue of the install');
            const edited = queue.newStagingPath();
            await Bun.write(edited, 'edited since the backup');
            queue.enqueueStaged(stagedUploadKey, edited, false);
            await bucket.waitForParked((write) => write.key === stagedUploadKey);

            const staged = await stage(dir, basename(archive()));
            expect(staged.code).toBe(0);
            expect(staged.stdout).not.toContain('pending upload');
            bucket.parkWrites = false;
            await bucket.landAllRemaining();
            await queue.drain({ flushNow: true });
            await live.stop();
            expect(await bucket.read(stagedUploadKey).text()).toBe('edited since the backup');
            const swapped = await swap(dir);
            expect(swapped.stderr).toBe('');
            expect(swapped.code).toBe(0);
            // The same restore again, before anything opened the home: the row is still there, its staged copy is not.
            const again = await stageAndSwap(dir, basename(archive()));

            const restored = await startS3Mount(dir, bucket);
            await restored.mount.uploadQueue?.drain({ flushNow: true });
            expect(pendingUploadCount(restored.mount)).toBe(0);
            await restored.stop();
            expect(await bucket.read(stagedUploadKey).text()).toBe('edited since the backup');
            expect(swapped.stdout).toContain(ALREADY_UPLOADED);
            expect(again).toContain(ALREADY_UPLOADED);
        });

        test('the stage keeps every pending upload the archive has bytes for, whatever the live mount did, and counts the rest', async () => {
            const dir = install();
            liveS3Mount(dir, {});
            const result = await stage(dir, await withUnbackedPendingRow(archive()));
            expect(result.stderr).toBe('');
            expect(result.code).toBe(0);
            expect(result.stdout).toContain('1 pending upload(s) are not replayed: the archive does not hold');
            const staged = join(dir, 'data/.restoring/data/home', s3User.id, 'mounts', S3_MOUNT_ID);
            expect(readFileSync(join(staged, PATHS.DRIVE.STAGING_DIR, stagedUploadName), 'utf8')).toBe(
                'not in the bucket yet',
            );
            expect(existsSync(join(staged, PATHS.DRIVE.DATA_DIR))).toBe(false);
        });

        // The folder of the files goes right after, so an upload passed over as missing would be gone from the stage.
        testUnlessRoot(
            'an upload the disk refuses to look at is staged, not counted as one the archive lacks',
            async () => {
                const { manifest, members } = await readServerManifest(archive());
                const restoring = scratch('restore-refused-');
                const locked = join(scratch('restore-locked-'), 'folder');
                const verify = verifyModule.verifyFolder;
                // The archive is unpacked and moved in one call, so its last check is the moment to lock the file.
                const spy = spyOn(verifyModule, 'verifyFolder').mockImplementation(async (folder) => {
                    const record = await verify(folder);
                    const uploads = listFiles(folder).filter(
                        (file) => readFileSync(file, 'utf8') === 'not in the bucket yet',
                    );
                    for (const file of uploads) {
                        mkdirSync(locked);
                        renameSync(file, join(locked, 'upload'));
                        symlinkSync(join(locked, 'upload'), file);
                        chmodSync(locked, 0);
                    }
                    return record;
                });
                try {
                    const missing = await stageServerArchive(
                        {
                            name: basename(archive()),
                            manifest,
                            members: new Map(members.map((member) => [member.name, member])),
                        },
                        restoring,
                        { s3FromArchive: false, onStep: () => {} },
                    );
                    expect(missing).toBe(0);
                } finally {
                    spy.mockRestore();
                    chmodSync(locked, 0o700);
                }
                const mount = join(restoring, 'data/home', s3User.id, 'mounts', S3_MOUNT_ID);
                expect(readFileSync(join(mount, PATHS.DRIVE.STAGING_DIR, stagedUploadName), 'utf8')).toBe(
                    'not in the bucket yet',
                );
            },
        );
    });
}

describe('the swap decides which pending uploads of an s3 mount are replayed', () => {
    const mountIn = (home: string) => join(home, 'mounts', S3_MOUNT_ID);

    let staged: string;
    beforeAll(async () => {
        staged = install();
        // Every state below copies it, so it outlives the test that comes first.
        dirs.pop();
        expect((await stage(staged, basename(fullArchive))).code).toBe(0);
    });
    afterAll(() => rmSync(staged, { recursive: true, force: true }));

    test.each([
        ['is not there', () => {}, ''],
        ['has it pending', (dir: string) => liveS3Mount(dir, { [stagedUploadKey]: stagedUploadName }), ''],
        ['has newer bytes pending', (dir: string) => liveS3Mount(dir, { [stagedUploadKey]: 'newer' }), ''],
        // A restore of the home gives every file a new key, and its old pending uploads stay in the copy it put aside.
        // So a key the live mount no longer has may never have reached the bucket.
        ['has no file for it', (dir: string) => liveS3Mount(dir, {}, ['rekeyed-by-a-restore']), ''],
        [
            'does not read',
            (dir: string) => {
                liveS3Mount(dir, {});
                writeFileSync(join(mountIn(homeDirOf(dir, s3User.id)), PATHS.DRIVE.METADATA_DB), 'A'.repeat(8192));
            },
            'every pending upload in the archive is replayed',
        ],
    ])('an upload is replayed when the live mount %s', async (_state, live, warning) => {
        const dir = scratch('restore-staged-copy-');
        cpSync(staged, dir, { recursive: true });
        live(dir);
        const swapped = await swap(dir);
        expect(swapped.code).toBe(0);
        if (warning) expect(swapped.stderr).toContain(warning);
        else expect(swapped.stderr).toBe('');
        expect(swapped.stdout).not.toContain('pending upload');
        const mount = mountIn(homeDirOf(dir, s3User.id));
        expect(readFileSync(join(mount, PATHS.DRIVE.STAGING_DIR, stagedUploadName), 'utf8')).toBe(
            'not in the bucket yet',
        );
        const db = new Database(join(mount, PATHS.DRIVE.METADATA_DB), { readonly: true });
        try {
            expect(db.query('SELECT storageKey, stagingPath FROM pending_uploads').all()).toEqual([
                { storageKey: stagedUploadKey, stagingPath: stagedUploadName },
            ]);
        } finally {
            db.close();
        }
    });

    test('a pending row whose staged name is a path deletes nothing outside staging/', async () => {
        const dir = scratch('restore-staged-path-');
        cpSync(staged, dir, { recursive: true });
        const stagedMount = mountIn(homeDirUnder(join(dir, 'data/.restoring/data'), s3User.id));
        const db = new Database(join(stagedMount, PATHS.DRIVE.METADATA_DB));
        try {
            db.run('UPDATE pending_uploads SET stagingPath = ?', [`../${PATHS.DRIVE.METADATA_DB}`]);
        } finally {
            db.close();
        }
        liveS3Mount(dir, {});

        const swapped = await swap(dir);
        expect(swapped.code).toBe(0);
        expect(swapped.stdout).not.toContain('pending upload');
        expect(existsSync(join(mountIn(homeDirOf(dir, s3User.id)), PATHS.DRIVE.METADATA_DB))).toBe(true);
    });

    test('an ack that a killed API left in the -wal alone counts as uploaded, and the swap leaves the live files as they were', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        liveS3Mount(dir, { [stagedUploadKey]: stagedUploadName });
        const metadata = join(mountIn(homeDirOf(dir, s3User.id)), PATHS.DRIVE.METADATA_DB);
        // The files as they are while the database is open are what a kill leaves; the close here folds them together.
        const killed = scratch('restore-killed-');
        const db = new Database(metadata);
        try {
            db.run('DELETE FROM pending_uploads');
            for (const suffix of ['', '-wal', '-shm']) cpSync(`${metadata}${suffix}`, join(killed, `db${suffix}`));
        } finally {
            db.close();
        }
        for (const suffix of ['', '-wal', '-shm']) cpSync(join(killed, `db${suffix}`), `${metadata}${suffix}`);

        const swapped = await swap(dir);
        expect(swapped.stderr).toBe('');
        expect(swapped.stdout).toContain(ALREADY_UPLOADED);
        expect(existsSync(join(mountIn(homeDirOf(dir, s3User.id)), PATHS.DRIVE.STAGING_DIR, stagedUploadName))).toBe(
            false,
        );
        const aside = join(mountIn(homeDirUnder(join(dir, asideDirs(dir)[0]), s3User.id)), PATHS.DRIVE.METADATA_DB);
        for (const suffix of ['', '-wal', '-shm']) {
            expect(readFileSync(`${aside}${suffix}`).equals(readFileSync(join(killed, `db${suffix}`)))).toBe(true);
        }
    });

    test('a live metadata.db that cannot be copied refuses the swap, and the next one goes through', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        liveS3Mount(dir, {});
        const wal = join(mountIn(homeDirOf(dir, s3User.id)), `${PATHS.DRIVE.METADATA_DB}-wal`);
        expect(Bun.spawnSync(['mkfifo', wal]).exitCode).toBe(0);
        const refused = await swap(dir);
        expect(refused.code).toBe(1);
        expect(refused.stderr).toContain(`${relative(dir, wal)} is not a plain file`);
        expect(refused.stderr).toContain('then run ./eigen restore again');
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(false);
        expect(existsSync(join(dir, INSTALL_COPIES))).toBe(false);
        expect(asideDirs(dir)).toEqual([]);
        rmSync(wal);

        const swapped = await swap(dir);
        expect(swapped.stderr).toBe('');
        expect(swapped.stdout).toContain(ALREADY_UPLOADED);
    });

    test('a swap of a team’s home cut off right after its marker has decided already, and the next --swap finishes it', async () => {
        const dir = install();
        expect((await stage(dir, basename(fullArchive))).code).toBe(0);
        liveS3Mount(dir, {});
        const team = teamOwnerId(s3User.id);
        mkdirSync(join(dir, 'data/team'), { recursive: true });
        for (const data of [join(dir, 'data'), join(dir, 'data/.restoring/data')])
            renameSync(homeDirUnder(data, s3User.id), homeDirUnder(data, team));
        const broken = await restoreCli(dir, ['--swap'], {
            preamble: [
                `import { spyOn } from 'bun:test';`,
                `import * as fs from 'node:fs';`,
                'const rename = fs.renameSync;',
                `spyOn(fs, 'renameSync').mockImplementation((from, to) => { rename(from, to); if (to === ${JSON.stringify(SWAP_MARKER)}) process.exit(9); });`,
            ],
        });
        expect(broken.code).toBe(9);
        expect(existsSync(join(dir, SWAP_MARKER))).toBe(true);

        const finished = await swap(dir);
        expect(finished.stderr).toBe('');
        expect(finished.code).toBe(0);
        const mount = mountIn(homeDirOf(dir, team));
        expect(existsSync(join(mount, PATHS.DRIVE.METADATA_DB))).toBe(true);
        expect(existsSync(join(mount, PATHS.DRIVE.STAGING_DIR, stagedUploadName))).toBe(false);
    });
});

test('importing cli/restore.ts opens nothing under the data root', async () => {
    const root = join(scratch('restore-import-'), 'data');
    const proc = Bun.spawn([process.execPath, '-e', `await import(${JSON.stringify(RESTORE_CLI)});`], {
        env: { PATH: process.env['PATH'], HOME: process.env['HOME'], EIGEN_DATA_ROOT: root },
        stdout: 'pipe',
        stderr: 'pipe',
    });
    const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(existsSync(root)).toBe(false);
});
