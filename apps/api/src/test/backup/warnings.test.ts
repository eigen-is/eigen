import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BackupManifest } from '@workspace/lib/types/backup';
import type { DrivePath } from '@workspace/lib/types/drive';
import { eq, sql } from 'drizzle-orm';
import { listArtifacts } from '../../lib/backup/artifacts';
import { runHomeBackup, startBackupJob } from '../../lib/backup/jobs';
import { restoreHome } from '../../lib/backup/restore';
import { verifyFolder } from '../../lib/backup/verify';
import { PATHS } from '../../lib/config/paths';
import type { Home } from '../../lib/home';
import { evictHome, getHome } from '../../lib/home/get-home';
import { createMountConfig } from '../../lib/mount';
import type { Mount } from '../../lib/mount/mount';
import { paths } from '../../lib/mount/schema';
import { readTotalSize } from '../../lib/mount/sizes';
import { saveThumbnail } from '../../lib/shared/thumbnails';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { DUMMY_S3, docSchema, provisionDoc } from '../fault-storage-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestUser,
    drivePost,
    driveUpload,
    getTestContext,
    TEST_PNG_BYTES,
} from '../setup';
import { testUnlessRoot, whileUnreadable } from '../unreadable-test-helpers';
import { findOrFail, present } from '../wait-test-helpers';
import { MARKER_DB_CONFIG, snapshotInto, waitForJob } from './backup-test-helpers';

const ORPHAN_WARNING = "entries that do not reach the drive's root, left out:";
const UNUSABLE_WARNING = 'entries with a name no path can hold, left out';
const LOST_WARNING = 'files with no object in storage, archived without their bytes:';

// Every home here is broken on purpose, and a whole-server backup in a later file would fail or warn on it.
const created: string[] = [];

afterAll(async () => {
    for (const id of created) await deleteUserCompletely(id);
});

// Awaits the suite's setup itself, since a describe may run first in a random order.
async function newUser(label: string): Promise<{ user: TestUser; home: Home; mountId: string; mount: Mount }> {
    await getTestContext();
    const user = await createTestUser(`backup-${label}-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', label);
    created.push(user.id);
    const home = await getHome(user.id);
    const [{ id: mountId }] = await assertJson<{ id: string }[]>(
        await authedRequest(user.sessionToken, `/drive/${user.id}/mounts`),
    );
    return { user, home, mountId, mount: findOrFail(home.drive.getMounts(), (m) => m.id === mountId) };
}

async function rootOf(user: TestUser, mountId: string): Promise<DrivePath> {
    return assertJson<DrivePath>(await authedRequest(user.sessionToken, `/drive/${user.id}/${mountId}/root`));
}

function upload(user: TestUser, mountId: string, parentId: string, name: string, body: BlobPart) {
    return driveUpload<DrivePath>(user.sessionToken, user.id, mountId, parentId, new File([body], name));
}

function metadataPath(homeDir: string, mountId: string): string {
    return join(homeDir, PATHS.DRIVE.ROOT, mountId, PATHS.DRIVE.METADATA_DB);
}

// What a hand edit in the sqlite3 CLI leaves: a write with foreign keys off.
function writeWithoutForeignKeys(homeDir: string, mountId: string, statements: [string, string[]][]): void {
    const db = new Database(metadataPath(homeDir, mountId));
    try {
        db.run('PRAGMA foreign_keys = OFF');
        for (const [sql, params] of statements) db.run(sql, params);
    } finally {
        db.close();
    }
}

function rowIds(dbPath: string): Set<string> {
    const db = new Database(dbPath, { readonly: true });
    try {
        return new Set(
            db
                .query<{ id: string }, []>('SELECT id FROM paths')
                .all()
                .map((row) => row.id),
        );
    } finally {
        db.close();
    }
}

function warningOf(manifest: BackupManifest, mountId: string, kind: string): string {
    return findOrFail(manifest.warnings ?? [], (warning) => warning.startsWith(`mount ${mountId}: ${kind}`));
}

describe('Backup of a home whose drives hold rows that do not reach the root', () => {
    const LOCAL_MOUNT_ID = 'backup-orphans-local';
    let user: TestUser;
    let home: Home;
    // Per mount: the ids left without a way to the root, and the child whose thumbnail must stay out.
    const orphans = new Map<string, { ids: string[]; childId: string; keptId: string }>();

    // A folder deleted with its child left behind, an a↔b cycle with a file in it, and a folder holding a file named
    // like one at the root, deleted the same way.
    async function seed(mountId: string): Promise<void> {
        const mount = findOrFail(home.drive.getMounts(), (m) => m.id === mountId);
        const root = await rootOf(user, mountId);
        const folder = (parentId: string, folderName: string) =>
            drivePost(user.sessionToken, user.id, mountId, `folder/${parentId}`, { folderName });
        const kept = await upload(user, mountId, root.id, 'kept.png', TEST_PNG_BYTES);
        await upload(user, mountId, root.id, 'same.txt', 'root bytes');
        const lost = await folder(root.id, 'Lost');
        const child = await upload(user, mountId, lost.id, 'lost-child.png', TEST_PNG_BYTES);
        for (const id of [kept.id, child.id]) {
            await saveThumbnail(
                mount.thumbsDir,
                id,
                Buffer.from(TEST_PNG_BYTES),
                'image/png',
                'x.png',
                mount.downloads.signal,
            );
        }
        const loopA = await folder(root.id, 'Loop A');
        const loopB = await folder(root.id, 'Loop B');
        const looped = await upload(user, mountId, loopA.id, 'looped.txt', 'looped bytes');
        const shadow = await folder(root.id, 'Shadow');
        const shadowed = await upload(user, mountId, shadow.id, 'same.txt', 'orphan bytes');
        writeWithoutForeignKeys(home.homeDir, mountId, [
            ['DELETE FROM paths WHERE id IN (?, ?)', [lost.id, shadow.id]],
            ['UPDATE paths SET parentId = ? WHERE id = ?', [loopB.id, loopA.id]],
            ['UPDATE paths SET parentId = ? WHERE id = ?', [loopA.id, loopB.id]],
        ]);
        orphans.set(mountId, {
            ids: [child.id, loopA.id, loopB.id, looped.id, shadowed.id],
            childId: child.id,
            keptId: kept.id,
        });
    }

    beforeAll(async () => {
        let mountId: string;
        ({ user, home, mountId } = await newUser('orphans'));
        const settings = await home.settings.set({
            mounts: { [LOCAL_MOUNT_ID]: { storageType: 'local', maxSizeMB: 100, enabled: true, name: 'By name' } },
        });
        await home.drive.addMount(
            createMountConfig(LOCAL_MOUNT_ID, present(settings.mounts?.[LOCAL_MOUNT_ID], 'the by-name mount')),
        );
        // The suite's default mount is local-key; the second one stores files by name.
        expect(findOrFail(home.drive.getMounts(), (m) => m.id === mountId).config.storageType).toBe('local-key');
        await seed(mountId);
        await seed(LOCAL_MOUNT_ID);
    });

    test('a full archive leaves them out, names them and verifies, and the live table keeps them', async () => {
        const { manifest, folder } = await snapshotInto(home, 'full');
        expect((await verifyFolder(folder)).failures).toEqual([]);
        for (const [mountId, { ids }] of orphans) {
            const warning = warningOf(manifest, mountId, ORPHAN_WARNING);
            for (const name of ['lost-child.png', 'Loop A', 'Loop B', 'looped.txt', 'same.txt']) {
                expect(warning).toContain(name);
            }
            const archived = rowIds(join(folder, 'home', PATHS.DRIVE.ROOT, mountId, PATHS.DRIVE.METADATA_DB));
            const live = rowIds(metadataPath(home.homeDir, mountId));
            for (const id of ids) {
                expect(archived.has(id)).toBe(false);
                expect(live.has(id)).toBe(true);
            }
        }
    });

    test('a full archive holds no thumbnail of them, and the bytes of a root file named like one stay its own', async () => {
        const { manifest, folder } = await snapshotInto(home, 'full');
        const paths = new Set(manifest.entries.map((entry) => entry.path));
        for (const [mountId, { childId, keptId }] of orphans) {
            const mountDir = `home/${PATHS.DRIVE.ROOT}/${mountId}`;
            expect(paths.has(`${mountDir}/${PATHS.DRIVE.THUMBS_DIR}/${keptId}.webp`)).toBe(true);
            expect(paths.has(`${mountDir}/${PATHS.DRIVE.THUMBS_DIR}/${childId}.webp`)).toBe(false);
            const data = `${mountDir}/${PATHS.DRIVE.DATA_DIR}`;
            expect(readFileSync(join(folder, data, 'same.txt'), 'utf8')).toBe('root bytes');
            expect([...paths].filter((path) => path.startsWith(`${data}/`)).sort()).toEqual(
                [`${data}/kept.png`, `${data}/same.txt`].sort(),
            );
        }
    });

    test('a drive whose root row is gone fails the home', async () => {
        const { home: rootless, mountId } = await newUser('rootless');
        writeWithoutForeignKeys(rootless.homeDir, mountId, [['DELETE FROM paths WHERE parentId IS NULL', []]]);
        const error = await rejectionOf(snapshotInto(rootless, 'full'));
        expect(error.message).toContain(`mount ${mountId}: the table has no root row`);
    });
});

// A row written before a name rule, or by a hand edit: a control character or a separator in a name no path can hold.
// Verify refuses an uploaded archive with one, so a capture that kept it would leave the home out of every archive.
// The second test restores its home, so each test makes its own.
describe('Backup of a home whose drive holds a name no path can hold', () => {
    // A home with two unusable rows, a file and a folder, and a file inside that folder.
    async function unusableHome() {
        const { user, home, mountId } = await newUser('unusable');
        const root = await rootOf(user, mountId);
        await upload(user, mountId, root.id, 'kept.txt', 'kept bytes');
        const control = await upload(user, mountId, root.id, 'control.txt', 'control bytes');
        const folder = await drivePost(user.sessionToken, user.id, mountId, `folder/${root.id}`, {
            folderName: 'Separated',
        });
        const insideId = (await upload(user, mountId, folder.id, 'inside.txt', 'inside bytes')).id;
        writeWithoutForeignKeys(home.homeDir, mountId, [
            ['UPDATE paths SET name = ? WHERE id = ?', ['control\x01.txt', control.id]],
            ['UPDATE paths SET name = ? WHERE id = ?', ['Sepa/rated', folder.id]],
        ]);
        return { user, home, mountId, unusable: [control.id, folder.id], insideId };
    }

    test('a full archive leaves them out with what is inside them, names them and verifies', async () => {
        const { home, mountId, unusable, insideId } = await unusableHome();
        const { manifest, folder } = await snapshotInto(home, 'full');
        expect((await verifyFolder(folder)).failures).toEqual([]);
        const warning = warningOf(manifest, mountId, UNUSABLE_WARNING);
        expect(warning).toStartWith(`mount ${mountId}: ${UNUSABLE_WARNING} with 1 more inside them:`);
        expect(warning).toContain('control\x01.txt');
        expect(warning).toContain('Sepa/rated');
        expect(manifest.warnings?.some((line) => line.includes(ORPHAN_WARNING))).toBe(false);
        const archived = rowIds(join(folder, 'home', PATHS.DRIVE.ROOT, mountId, PATHS.DRIVE.METADATA_DB));
        const live = rowIds(metadataPath(home.homeDir, mountId));
        for (const id of [...unusable, insideId]) {
            expect(archived.has(id)).toBe(false);
            expect(live.has(id)).toBe(true);
        }
        const data = `home/${PATHS.DRIVE.ROOT}/${mountId}/${PATHS.DRIVE.DATA_DIR}`;
        expect(manifest.entries.map((entry) => entry.path).filter((path) => path.startsWith(data))).toEqual([
            `${data}/kept.txt`,
        ]);
    });

    test("a restore of that archive counts only the files it kept in the drive's total", async () => {
        const { user, home, mountId } = await unusableHome();
        // The total read first caches the size of every folder, the root's with the left-out bytes in it.
        const live = findOrFail(home.drive.getMounts(), (m) => m.id === mountId);
        expect(readTotalSize(live)).toBeGreaterThan(0);
        const job = await waitForJob(
            startBackupJob('backup', user.id, undefined, (started, onProgress) =>
                runHomeBackup(user.id, started, onProgress),
            ).id,
        );
        expect(job.error).toBeUndefined();
        await restoreHome(present(job.artifact, 'the archive'), user.id, `restore-unusable-${crypto.randomUUID()}`);
        const restored = findOrFail((await getHome(user.id)).drive.getMounts(), (m) => m.id === mountId);
        const [{ bytes }] = restored.db
            .select({ bytes: sql<number>`COALESCE(SUM(${paths.size}), 0)` })
            .from(paths)
            .where(eq(paths.type, 'file'))
            .all();
        expect(readTotalSize(restored)).toBe(bytes);
    });
});

// The second test restores its home, so each test makes its own.
describe('Backup of a home whose drive lost files', () => {
    // A home whose plain file, container data.db and version snapshot have no object in storage. The rows whose
    // objects are gone come back by the archive path the warning names them by.
    async function lostFilesHome() {
        const { user, home, mountId, mount } = await newUser('lost');
        const root = await rootOf(user, mountId);
        const doc = (fileName: string) =>
            drivePost(user.sessionToken, user.id, mountId, `folder/${root.id}/create/doc`, { fileName });
        await upload(user, mountId, root.id, 'kept.png', TEST_PNG_BYTES);
        const plain = await upload(user, mountId, root.id, 'lost.png', TEST_PNG_BYTES);

        const container = await doc('Lost Doc');
        const versioned = await doc('Versioned Doc');
        const saved = await authedRequest(
            user.sessionToken,
            `/drive/${user.id}/${mountId}/file/${versioned.id}/versions/save`,
            { method: 'POST' },
        );
        expect(saved.status).toBe(200);
        const versions = present(await mount.getChildByName(versioned.id, 'versions'), 'the versions folder');
        const [snapshot] = await mount.db.select().from(paths).where(eq(paths.parentId, versions.id)).all();

        // Closed first: with a live handle the copy comes from VACUUM INTO and never reaches storage. The close's
        // final sync kicks a content reindex, which would open data.db again.
        const dataDb = present(await mount.getChildByName(container.id, 'data.db'), 'data.db');
        const kick = spyOn(present(mount.reindexQueue, 'the reindex queue'), 'kick').mockImplementation(() => {});
        try {
            await mount.closeDatabase(dataDb.id, { skipFinalSnapshot: true });
            for (const id of [plain.id, dataDb.id, snapshot.id]) {
                expect((await mount.getPath(id))?.size).toBeGreaterThan(0);
                await mount.storage.delete(await mount.getStorageKey(id));
            }
        } finally {
            kick.mockRestore();
        }
        const lost = new Map([
            ['lost.png', plain.id],
            ['Lost Doc.eigendoc/data.db', dataDb.id],
            [`Versioned Doc.eigendoc/versions/${snapshot.name}`, snapshot.id],
        ]);
        return { user, home, mountId, lost };
    }

    test('the archive keeps their rows without bytes, names them and verifies', async () => {
        const { home, mountId, lost } = await lostFilesHome();
        const { manifest, folder } = await snapshotInto(home);
        expect((await verifyFolder(folder)).failures).toEqual([]);
        const warning = warningOf(manifest, mountId, LOST_WARNING);
        const data = `home/${PATHS.DRIVE.ROOT}/${mountId}/${PATHS.DRIVE.DATA_DIR}`;
        const entries = new Set(manifest.entries.map((entry) => entry.path));
        expect(entries.has(`${data}/kept.png`)).toBe(true);
        const archived = rowIds(join(folder, 'home', PATHS.DRIVE.ROOT, mountId, PATHS.DRIVE.METADATA_DB));
        for (const [relPath, id] of lost) {
            expect(warning).toContain(relPath);
            expect(entries.has(`${data}/${relPath}`)).toBe(false);
            expect(archived.has(id)).toBe(true);
        }
    });

    test('the admin pane lists the warnings, and the archive restores a home whose rows have no object', async () => {
        const { user, mountId, lost } = await lostFilesHome();
        const job = await waitForJob(
            startBackupJob('backup', user.id, undefined, (started, onProgress) =>
                runHomeBackup(user.id, started, onProgress),
            ).id,
        );
        expect(job.error).toBeUndefined();
        const artifact = findOrFail(await listArtifacts(user.id), (listed) => listed.name === job.artifact);
        expect(artifact.verify.status).toBe('verified');
        expect(artifact.manifest?.warnings?.[0]).toStartWith(`mount ${mountId}: ${LOST_WARNING}`);

        await restoreHome(artifact.name, user.id, `restore-lost-${crypto.randomUUID()}`);
        const restored = findOrFail((await getHome(user.id)).drive.getMounts(), (m) => m.id === mountId);
        for (const id of lost.values()) {
            expect((await restored.getPath(id))?.id).toBe(id);
            expect(await restored.readKey(await restored.getStorageKey(id))).toBeNull();
        }
    });
});

describe('Backup of a drive that holds no object at all', () => {
    const BY_NAME_MOUNT_ID = 'backup-moved-aside-local';

    test('a drive whose every object is gone fails the home as unreachable', async () => {
        const { user, home, mountId, mount } = await newUser('all-lost');
        const root = await rootOf(user, mountId);
        for (const name of ['a.png', 'b.png']) {
            const file = await upload(user, mountId, root.id, name, TEST_PNG_BYTES);
            await mount.storage.delete(await mount.getStorageKey(file.id));
        }
        const error = await rejectionOf(snapshotInto(home));
        expect(error.message).toContain(`mount ${mountId}: storage unreachable`);
    });

    // The drive could not open it either, so only the settings name it.
    testUnlessRoot('a drive whose metadata.db cannot be read fails the home', async () => {
        const { home } = await newUser('unreadable-metadata');
        const id = 'unreadable-metadata';
        await home.settings.set({ mounts: { [id]: { storageType: 'local-key', maxSizeMB: 100, enabled: true } } });
        const mountDir = join(home.homeDir, PATHS.DRIVE.ROOT, id);
        mkdirSync(mountDir, { recursive: true });
        const metadataPath = join(mountDir, PATHS.DRIVE.METADATA_DB);
        writeFileSync(metadataPath, '');
        await whileUnreadable(metadataPath, 'folder', async () => {
            expect((await rejectionOf(snapshotInto(home))).message).toContain(`mount ${id} cannot be read`);
        });
    });

    // An open document is copied from its handle, which reads no storage, so it cannot vouch for the store.
    test('a drive whose data folder is moved aside fails the home with a document open on it', async () => {
        const { user, home, mountId } = await newUser('moved-aside');
        const settings = await home.settings.set({
            mounts: { [BY_NAME_MOUNT_ID]: { storageType: 'local', maxSizeMB: 100, enabled: true, name: 'By name' } },
        });
        await home.drive.addMount(
            createMountConfig(BY_NAME_MOUNT_ID, present(settings.mounts?.[BY_NAME_MOUNT_ID], 'the by-name mount')),
        );
        for (const id of [mountId, BY_NAME_MOUNT_ID]) {
            const mount = findOrFail(home.drive.getMounts(), (m) => m.id === id);
            const root = await rootOf(user, id);
            for (const name of ['a.png', 'b.png']) await upload(user, id, root.id, name, TEST_PNG_BYTES);
            const { dataDbId } = await provisionDoc(mount);
            const managed = await mount.createDatabase(MARKER_DB_CONFIG, dataDbId);
            managed.db.insert(docSchema.items).values({ id: 1, data: 'open' }).run();
            expect(mount.documentDbs.get(dataDbId)?.db).toBe(managed);
        }
        for (const id of [mountId, BY_NAME_MOUNT_ID]) {
            const dataDir = join(home.homeDir, PATHS.DRIVE.ROOT, id, PATHS.DRIVE.DATA_DIR);
            renameSync(dataDir, `${dataDir}-aside`);
            try {
                const error = await rejectionOf(snapshotInto(home));
                expect(error.message).toContain(`mount ${id}: storage unreachable`);
            } finally {
                renameSync(`${dataDir}-aside`, dataDir);
            }
        }
    });
});

describe('Backup of a drive with one file the disk refuses', () => {
    // The stored file goes by an id here, so only the name in the drive tells an admin which one it is.
    testUnlessRoot.each(['folder', 'file'] as const)(
        'refused by its %s, the file fails the home and is named as its drive shows it',
        async (locked) => {
            const { user, home, mountId, mount } = await newUser('unreadable');
            const root = await rootOf(user, mountId);
            await upload(user, mountId, root.id, 'kept.png', TEST_PNG_BYTES);
            const photos = await drivePost(user.sessionToken, user.id, mountId, `folder/${root.id}`, {
                folderName: 'Photos',
            });
            const { id } = await upload(user, mountId, photos.id, 'refused.png', TEST_PNG_BYTES);
            const stored = join(mount.dataDir, await mount.getStorageKey(id));
            await whileUnreadable(stored, locked, async () => {
                const { message } = await rejectionOf(snapshotInto(home));
                expect(message).toStartWith(`mount ${mountId}: Photos/refused.png: EACCES: permission denied`);
            });
        },
    );

    // Without the warning nobody is told, and the archive counts as complete.
    testUnlessRoot('a drive that is switched off is left out with a warning that names the file', async () => {
        const { user, home } = await newUser('unreadable-off');
        const id = 'backup-refused-off';
        const on = await home.settings.set({
            mounts: { [id]: { storageType: 'local', maxSizeMB: 100, enabled: true, name: 'Switched off' } },
        });
        const settings = present(on.mounts?.[id], 'the mount settings');
        await home.drive.addMount(createMountConfig(id, settings));
        const root = await rootOf(user, id);
        for (const name of ['kept.png', 'refused.png']) await upload(user, id, root.id, name, TEST_PNG_BYTES);
        await home.settings.set({ mounts: { [id]: { ...settings, enabled: false } } });
        await evictHome(user.id);

        const stored = join(home.homeDir, PATHS.DRIVE.ROOT, id, PATHS.DRIVE.DATA_DIR, 'refused.png');
        const reopened = await getHome(user.id);
        await whileUnreadable(stored, 'folder', async () => {
            const { manifest } = await snapshotInto(reopened);
            expect(manifest.mounts.find((mount) => mount.id === id)?.files).toBe(0);
            expect(manifest.warnings).toHaveLength(1);
            const [warning] = present(manifest.warnings, 'the warnings');
            expect(warning).toStartWith(`drive "Switched off" (${id}) is switched off, and none of its files are in`);
            expect(warning).toContain('refused.png: EACCES: permission denied');
        });
    });

    // Full reads only what an s3 drive keeps on the server's disk, so there its bucket is no excuse.
    testUnlessRoot('a switched-off s3 drive the disk refuses is a warning at Full alone', async () => {
        const { user, home } = await newUser('unreadable-off-s3');
        const id = 'backup-refused-off-s3';
        await home.settings.set({
            mounts: { [id]: { storageType: 's3', maxSizeMB: 100, enabled: false, name: 'Bucket', s3Config: DUMMY_S3 } },
        });
        const metadata = metadataPath(home.homeDir, id);
        mkdirSync(dirname(metadata), { recursive: true });
        writeFileSync(metadata, '');
        await evictHome(user.id);
        const reopened = await getHome(user.id);
        await whileUnreadable(metadata, 'folder', async () => {
            expect((await snapshotInto(reopened, 'full')).manifest.warnings).toHaveLength(1);
            expect((await snapshotInto(reopened, 'full-s3')).manifest.warnings).toBeUndefined();
        });
    });
});
