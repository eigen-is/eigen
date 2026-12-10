import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as nodeFs from 'node:fs';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { DrivePath } from '@workspace/lib/types/drive';
import { FAILED_RESTORE_SUFFIX, PRE_RESTORE_SUFFIX } from '@workspace/lib/validation';
import { auth } from '../../lib/auth/auth';
import { packFolder } from '../../lib/backup/archive';
import { withHomeSlot } from '../../lib/backup/jobs';
import { buildHomeFolderName, freeArtifactName, getBackupsDir, isRestoreStagingName } from '../../lib/backup/paths';
import * as recoveryModule from '../../lib/backup/recovery';
import { recoverRestoresAfterRestart } from '../../lib/backup/recovery';
import { restoreHome, restoreSafetyCopy } from '../../lib/backup/restore';
import { deleteSafetyCopy, listSafetyCopies } from '../../lib/backup/safety-copy';
import { snapshotHome } from '../../lib/backup/snapshot-home';
import { updateServerSettings } from '../../lib/config/server-settings';
import { ApiError } from '../../lib/core';
import { getDataEpoch } from '../../lib/home/data-epoch';
import { evictHome, getHome } from '../../lib/home/get-home';
import * as mountHelpers from '../../lib/mount/helpers';
import type { Mount } from '../../lib/mount/mount';
import { LocalStorage } from '../../lib/storage/local-storage';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { FakeS3Server } from '../fake-s3-server';
import {
    createHomeFaultMount,
    passStorageDeadline,
    registerFaultMount,
    SETTLE_BOUND_MS,
    settleContainer,
    settlesWithin,
    unregisterFaultMount,
} from '../fault-storage-helpers';
import type { TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestUser,
    createTestUserOnStorage,
    driveGetList,
    driveUpload,
    eventually,
    extractSessionToken,
    firstMountId,
    getTestContext,
    openMountMetadata,
    present,
    rejectionOf,
    TEST_DATA_DIR,
    TEST_PNG_BYTES,
} from '../setup';

const MOUNT_ID = 'safety-s3';
const PASSWORD = 'testpassword123';
// The fake bucket, outside the home so a restore of the home folder never touches it.
const BACKING = join(TEST_DATA_DIR, 'safety-s3-backing');
// What the bucket holds for the PNG's key after the backup: an edit a restore must not overwrite.
const EDITED_BYTES = new TextEncoder().encode('edited in the bucket after the backup ran');
// Smaller than any real home folder, so a listing of this size can only be a fresh measurement.
const MARKER_BYTES = 512;
// Each run of the file signs up its own people, so a rerun in one process finds none of the last run's addresses.
const RUN = crypto.randomUUID().slice(0, 8);

function fileKeysOf(metadataPath: string): string[] {
    const db = openMountMetadata(metadataPath);
    try {
        // A remote mount stores flat keys, so the key of a file row is its own `file` value.
        return db
            .query<{ file: string }, []>("SELECT file FROM paths WHERE type = 'file'")
            .all()
            .map((row) => row.file)
            .sort();
    } finally {
        db.close();
    }
}

function keyOf(metadataPath: string, pathId: string): string {
    const db = openMountMetadata(metadataPath);
    try {
        const row = db.query<{ file: string }, [string]>('SELECT file FROM paths WHERE id = ?').get(pathId);
        return present(row, `the paths row of ${pathId}`).file;
    } finally {
        db.close();
    }
}

// The sum of the sizes of every file under `dir`, which is what a listed safety copy weighs.
function folderBytes(dir: string): number {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .reduce((bytes, entry) => bytes + statSync(join(entry.parentPath, entry.name)).size, 0);
}

async function bytesInBucket(mount: Mount, storageKey: string): Promise<Uint8Array | null> {
    // storage.read goes straight to the backing store — never the staged copy mount.readKey prefers.
    const file = mount.storage.read(storageKey);
    if (!(await file.exists())) return null;
    return new Uint8Array(await file.arrayBuffer());
}

function safetyCopies(userId: string, suffix = PRE_RESTORE_SUFFIX): string[] {
    return readdirSync(join(TEST_DATA_DIR, 'home')).filter((name) => name.startsWith(`${userId}${suffix}`));
}

describe('Backup safety copies of an s3 home', () => {
    let userId: string;
    let token: string;
    let homeDir: string;
    let mount: Mount;
    let artifact: string;
    let metadataPath: string;
    let pngId: string;
    let pngKey: string;
    let versionId: string;
    let versionKey: string;
    let ghostId: string;
    let ghostKey: string;
    let dataDbKey: string;
    let dataDbBytes: Uint8Array | null;
    let keysBefore: string[];
    let keysAfter: string[];
    // The restored keys with an object behind them: the byte-less row was rekeyed but nothing was
    // staged for it, so no delete can take an object of its.
    let objectKeysAfter: string[];

    beforeAll(async () => {
        await getTestContext();
        const email = `safety-s3-${RUN}@test.eigen.is`;
        const signUp = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: 'Safety S3' } });
        const signIn = await auth.api.signInEmail({ returnHeaders: true, body: { email, password: PASSWORD } });
        userId = signUp.user.id;
        token = extractSessionToken(signIn.headers);

        mkdirSync(BACKING, { recursive: true });
        const home = await getHome(userId);
        homeDir = home.homeDir;
        ({ mount } = await createHomeFaultMount(home, MOUNT_ID, BACKING));
        await mount.init();
        registerFaultMount(home.drive, mount);
        metadataPath = join(homeDir, 'mounts', MOUNT_ID, 'metadata.db');

        const root = await assertJson<DrivePath>(await authedRequest(token, `/drive/${userId}/${MOUNT_ID}/root`));
        const png = await driveUpload<DrivePath>(
            token,
            userId,
            MOUNT_ID,
            root.id,
            new File([TEST_PNG_BYTES], 'bucket.png', { type: 'image/png' }),
        );
        pngId = png.id;
        const doc = await assertJson<DrivePath>(
            await authedRequest(token, `/drive/${userId}/${MOUNT_ID}/folder/${root.id}/create/doc`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fileName: 'Bucket Doc' }),
            }),
        );
        const savedVersion = await assertJson<DrivePath>(
            await authedRequest(token, `/drive/${userId}/${MOUNT_ID}/file/${doc.id}/versions/save`, { method: 'POST' }),
        );
        versionId = savedVersion.id;
        // A row with no object behind it: a touched file whose upload never landed. The archive
        // carries no bytes for it, and a restore still has to take its key away from it.
        ghostId = await mount.touchFile(root.id, 'ghost.txt', 'text/plain');
        await settleContainer(mount, doc.id);
        await mount.uploadQueue?.drain({ flushNow: true });

        pngKey = await mount.getStorageKey(pngId);
        versionKey = await mount.getStorageKey(versionId);
        ghostKey = await mount.getStorageKey(ghostId);
        dataDbKey = await mount.getStorageKey(present(await mount.getChildByName(doc.id, 'data.db'), 'data.db').id);
        keysBefore = fileKeysOf(metadataPath);
        dataDbBytes = await bytesInBucket(mount, dataDbKey);

        const staging = mkdtempSync(join(TEST_DATA_DIR, 'safety-s3-backup-'));
        await snapshotHome(home, staging);
        artifact = freeArtifactName(userId, new Date());
        await packFolder(join(staging, buildHomeFolderName(userId)), join(getBackupsDir(), artifact));
        rmSync(staging, { recursive: true, force: true });

        // The state a restore must not destroy: the object under the PNG's key holds bytes written
        // AFTER the backup, exactly as an edit through the mount would have left them.
        await mount.storage.write(pngKey, EDITED_BYTES);

        unregisterFaultMount(home.drive, MOUNT_ID);
        await mount.closeAllDatabases();
        await restoreHome(artifact, userId, `safety-s3-${Date.now()}`);
        keysAfter = fileKeysOf(metadataPath);
        const ghostFresh = keyOf(metadataPath, ghostId);
        objectKeysAfter = keysAfter.filter((key) => key !== ghostFresh);
    });

    afterAll(() => {
        rmSync(join(getBackupsDir(), artifact), { force: true });
        rmSync(BACKING, { recursive: true, force: true });
    });

    test('a restore rekeys every row and leaves the objects the safety copy points at alone', async () => {
        for (const key of [dataDbKey, ghostKey, pngKey, versionKey]) expect(keysBefore).toContain(key);
        expect(keysAfter.length).toBe(keysBefore.length);
        expect(keysAfter.filter((key) => keysBefore.includes(key))).toEqual([]);
        // The row id still leads the key, so an object is traceable to its file without the table.
        expect(keyOf(metadataPath, pngId).startsWith(`${pngId}-r`)).toBe(true);
        // A version snapshot is a file row like any other, and so is a container's data.db.
        expect(keyOf(metadataPath, versionId).startsWith(`${versionId}-r`)).toBe(true);
        // The row the archive carries no bytes for is rekeyed too: keeping its old key would leave
        // the live home and the safety copy naming one object, for a late upload to land on.
        expect(keyOf(metadataPath, ghostId).startsWith(`${ghostId}-r`)).toBe(true);

        expect(await bytesInBucket(mount, pngKey)).toEqual(EDITED_BYTES);
        expect(await bytesInBucket(mount, dataDbKey)).toEqual(present(dataDbBytes, 'the data.db in the bucket'));
    });

    test('the archive bytes drain to the fresh keys, beside the untouched old ones', async () => {
        const home = await getHome(userId);
        const { mount: restored } = await createHomeFaultMount(home, MOUNT_ID, BACKING);
        await restored.init();
        try {
            await restored.uploadQueue?.drain({ flushNow: true });
            const freshKey = await restored.getStorageKey(pngId);
            expect(keysAfter).toContain(freshKey);
            expect(await bytesInBucket(restored, freshKey)).toEqual(TEST_PNG_BYTES);
            expect(await bytesInBucket(restored, pngKey)).toEqual(EDITED_BYTES);
            // Nothing was staged for the byte-less row, so its fresh key names no object at all.
            expect(await bytesInBucket(restored, await restored.getStorageKey(ghostId))).toBeNull();
        } finally {
            await restored.closeAllDatabases();
        }
    });

    test('restoring the safety copy serves the bytes the bucket held before the restore', async () => {
        const copies = safetyCopies(userId);
        expect(copies).toHaveLength(1);
        const [copy] = copies;
        // Measured (and memoized) while the folder is still a safety copy, so the assertion at the
        // end of this test says something about the memo and not about the walk.
        const measured = (await listSafetyCopies(userId)).find((entry) => entry.name === copy);
        expect(measured?.bytes).toBe(folderBytes(join(TEST_DATA_DIR, 'home', copy)));

        await restoreSafetyCopy(userId, copy, `safety-s3-undo-${Date.now()}`);

        expect(fileKeysOf(metadataPath)).toEqual(keysBefore);
        const home = await getHome(userId);
        const { mount: back } = await createHomeFaultMount(home, MOUNT_ID, BACKING);
        await back.init();
        try {
            const file = present(await back.readFile(pngId), 'the restored png');
            expect(new Uint8Array(await file.arrayBuffer())).toEqual(EDITED_BYTES);
        } finally {
            await back.closeAllDatabases();
        }

        // The home as the first restore left it is a safety copy of its own now, fresh keys and all.
        const replacedCopies = safetyCopies(userId);
        expect(replacedCopies).toHaveLength(1);
        const [replaced] = replacedCopies;
        expect(fileKeysOf(join(TEST_DATA_DIR, 'home', replaced, 'mounts', MOUNT_ID, 'metadata.db'))).toEqual(keysAfter);

        // The measurement was renamed away with the folder. A later copy can land on that name (one
        // stamp per second), and it would otherwise be listed with the size of this one.
        const revived = join(TEST_DATA_DIR, 'home', copy);
        mkdirSync(revived, { recursive: true });
        writeFileSync(join(revived, 'marker.bin'), Buffer.alloc(MARKER_BYTES));
        const relisted = (await listSafetyCopies(userId)).find((entry) => entry.name === copy);
        expect(relisted?.bytes).toBe(MARKER_BYTES);
        rmSync(revived, { recursive: true, force: true });
    });

    test('a delete that cannot reach the bucket keeps the folder and says so', async () => {
        const [copy] = safetyCopies(userId);
        const copyDir = join(TEST_DATA_DIR, 'home', copy);
        // createHomeFaultMount registers its mount with Drive directly, so the home's settings.json
        // carries no entry for it — write the one a real s3 mount would have.
        writeFileSync(
            join(copyDir, 'settings.json'),
            JSON.stringify({
                mounts: { [MOUNT_ID]: { storageType: 's3', enabled: true, s3Config: mount.config.s3Config } },
            }),
        );
        const inner = new LocalStorage(join(BACKING, MOUNT_ID));
        // An outage, a 403, a rotated key: both backends answer a failed delete with `false`.
        const spy = spyOn(mountHelpers, 'createMountStorage').mockReturnValue({
            read: (key: string) => inner.read(key),
            write: (key: string, data: Parameters<LocalStorage['write']>[1]) => inner.write(key, data),
            exists: (key: string) => inner.exists(key),
            size: (key: string) => inner.size(key),
            delete: async () => false,
            deleteMany: async (keys: readonly string[]) => [...keys],
        });
        try {
            expect((await rejectionOf(deleteSafetyCopy(copyDir, homeDir))).message).toBe(
                'An object could not be deleted; the safety copy was kept',
            );
            expect(existsSync(copyDir)).toBe(true);
            for (const key of objectKeysAfter) expect(await mount.storage.exists(key)).toBe(true);
        } finally {
            spy.mockRestore();
        }
    });

    // The delete stops at the first key the storage deadline gives up on.
    test('a delete against a bucket that never answers gives the home slot back', async () => {
        const [copy] = safetyCopies(userId);
        const copyDir = join(TEST_DATA_DIR, 'home', copy);
        const fake = new FakeS3Server(new LocalStorage(join(BACKING, MOUNT_ID)));
        const s3Config = await fake.start();
        for (const key of keysAfter) fake.faults.set(key, 'stall');
        writeFileSync(
            join(copyDir, 'settings.json'),
            JSON.stringify({ mounts: { [MOUNT_ID]: { storageType: 's3', enabled: true, s3Config } } }),
        );
        const { started: deleting } = await passStorageDeadline(
            () => withHomeSlot(userId, () => deleteSafetyCopy(copyDir, homeDir)).catch(() => {}),
            () => fake.heldCount > 0,
        );
        try {
            expect(await settlesWithin([deleting], SETTLE_BOUND_MS)).toBe(true);
            expect(existsSync(copyDir)).toBe(true);
            expect(fake.heldCount + fake.abandoned).toBe(1);
        } finally {
            // Never heal: an answered DELETE would take the objects the next test needs.
            await fake.stop();
            await deleting;
        }
    });

    test('deleting a safety copy takes only the objects nothing else points at', async () => {
        const [copy] = safetyCopies(userId);
        const copyDir = join(TEST_DATA_DIR, 'home', copy);
        const spy = spyOn(mountHelpers, 'createMountStorage').mockReturnValue(
            new LocalStorage(join(BACKING, MOUNT_ID)),
        );
        try {
            // A second copy of the same state: both name the same objects, so neither delete may take
            // them. Deleting the duplicate leaves every one of them where it is.
            const sibling = join(TEST_DATA_DIR, 'home', `${userId}${PRE_RESTORE_SUFFIX}20200101-000000`);
            cpSync(copyDir, sibling, { recursive: true });
            await deleteSafetyCopy(sibling, homeDir);
            expect(existsSync(sibling)).toBe(false);
            for (const key of objectKeysAfter) expect(await mount.storage.exists(key)).toBe(true);

            // With no live home to compare against, nothing in the bucket is provably unreferenced.
            const orphaned = join(TEST_DATA_DIR, 'home', `${userId}${PRE_RESTORE_SUFFIX}20200202-000000`);
            cpSync(copyDir, orphaned, { recursive: true });
            const homeAway = `${homeDir}.away`;
            renameSync(homeDir, homeAway);
            await deleteSafetyCopy(orphaned, homeDir);
            renameSync(homeAway, homeDir);
            expect(existsSync(orphaned)).toBe(false);
            for (const key of objectKeysAfter) expect(await mount.storage.exists(key)).toBe(true);

            // Now the last folder that stood for that state goes, and its objects with it.
            await deleteSafetyCopy(copyDir, homeDir);
            expect(existsSync(copyDir)).toBe(false);
            for (const key of keysAfter) expect(await bytesInBucket(mount, key)).toBeNull();
            // Everything the live home points at survives every one of those deletes.
            for (const key of keysBefore) {
                if (key === ghostKey) continue; // never had an object of its own
                expect(await mount.storage.exists(key)).toBe(true);
            }
        } finally {
            spy.mockRestore();
        }
    });
});

describe('Backup restore of a safety copy that does not survive its checks', () => {
    let userId: string;
    let token: string;
    let homeDir: string;
    let mountId: string;
    let rootId: string;
    let artifact: string;

    beforeAll(async () => {
        await getTestContext();
        const email = `safety-rollback-${RUN}@test.eigen.is`;
        const signUp = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: 'Safety Rollback' } });
        const signIn = await auth.api.signInEmail({ returnHeaders: true, body: { email, password: PASSWORD } });
        userId = signUp.user.id;
        token = extractSessionToken(signIn.headers);
        homeDir = (await getHome(userId)).homeDir;

        const mounts = await assertJson<{ id: string }[]>(await authedRequest(token, `/drive/${userId}/mounts`));
        mountId = mounts[0].id;
        rootId = (await assertJson<DrivePath>(await authedRequest(token, `/drive/${userId}/${mountId}/root`))).id;
        await driveUpload(
            token,
            userId,
            mountId,
            rootId,
            new File([TEST_PNG_BYTES], 'before.png', { type: 'image/png' }),
        );

        const staging = mkdtempSync(join(TEST_DATA_DIR, 'safety-rollback-backup-'));
        await snapshotHome(await getHome(userId), staging);
        artifact = freeArtifactName(userId, new Date());
        await packFolder(join(staging, buildHomeFolderName(userId)), join(getBackupsDir(), artifact));
        rmSync(staging, { recursive: true, force: true });

        await driveUpload(
            token,
            userId,
            mountId,
            rootId,
            new File([TEST_PNG_BYTES], 'after.png', { type: 'image/png' }),
        );
        await restoreHome(artifact, userId, `safety-rollback-${Date.now()}`);
    });

    afterAll(() => {
        rmSync(join(getBackupsDir(), artifact), { force: true });
    });

    // A process killed after the copy is in place and before the marker goes: the next boot finds the marker and a
    // folder at the home's path. That folder is the pristine copy, so it goes back under its own name.
    test('a safety-copy restore killed before its marker goes is put back under the copy name at boot', async () => {
        const [copy] = safetyCopies(userId);
        const jobId = `safety-killed-${Date.now()}`;
        const spies = [
            spyOn(recoveryModule, 'dropRestoringMarker').mockImplementation(() => {}),
            spyOn(recoveryModule, 'wipeRestoreStagingDir').mockImplementation(async () => {}),
        ];
        try {
            await restoreSafetyCopy(userId, copy, jobId);
        } finally {
            for (const spy of spies) spy.mockRestore();
        }
        recoverRestoresAfterRestart();

        expect(safetyCopies(userId)).toEqual([copy]);
        expect(safetyCopies(userId, FAILED_RESTORE_SUFFIX)).toEqual([]);
        const listed = await assertJson<DrivePath[]>(
            await authedRequest(token, `/drive/${userId}/${mountId}/folder/${rootId}`),
        );
        expect(listed.map((item) => item.name).sort()).toEqual(['before.png', 'chats']);
    });

    test('a failed restore puts the copy back under the name it came from', async () => {
        const copies = safetyCopies(userId);
        expect(copies).toHaveLength(1);
        const [copy] = copies;
        const copyDir = join(TEST_DATA_DIR, 'home', copy);
        // A database the in-place check cannot open: the install throws after both folders have
        // moved, which is the one moment the rollback has to get right.
        writeFileSync(join(copyDir, 'eigen.calendar', 'calendar.db'), 'not a database at all');

        const failed = await rejectionOf(restoreSafetyCopy(userId, copy, `safety-rollback-fail-${Date.now()}`));
        expect(failed.message).toBe(
            `${join(copyDir, 'eigen.calendar', 'calendar.db')} did not survive the restore: file is not a database`,
        );

        // The copy keeps its own name — a `.failed-restore-` one would leave a pristine home the
        // admin can only delete — and the home serves again from the folder it was in.
        expect(existsSync(copyDir)).toBe(true);
        expect(safetyCopies(userId)).toEqual([copy]);
        expect(safetyCopies(userId, FAILED_RESTORE_SUFFIX)).toEqual([]);
        expect(existsSync(homeDir)).toBe(true);
        const listed = await assertJson<DrivePath[]>(
            await authedRequest(token, `/drive/${userId}/${mountId}/folder/${rootId}`),
        );
        expect(listed.map((item) => item.name)).toContain('before.png');
    });

    test('deleting the owner takes its safety copies, and a copy that outlived its owner cannot be restored', async () => {
        const ctx = await getTestContext();
        const [copy] = safetyCopies(userId);
        const copyDir = join(TEST_DATA_DIR, 'home', copy);
        const aside = join(TEST_DATA_DIR, `${copy}-aside`);
        cpSync(copyDir, aside, { recursive: true });
        try {
            const del = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${userId}`, {
                method: 'DELETE',
            });
            expect(del.status).toBe(200);
            expect(existsSync(homeDir)).toBe(false);
            expect(existsSync(copyDir)).toBe(false);

            renameSync(aside, copyDir);
            const refused = await rejectionOf(restoreSafetyCopy(userId, copy, `safety-rollback-gone-${Date.now()}`));
            expect(refused instanceof ApiError && refused.status).toBe(404);
            expect(refused.message).toBe(`${userId} no longer exists`);
            expect(existsSync(copyDir)).toBe(true);
        } finally {
            rmSync(aside, { recursive: true, force: true });
            rmSync(copyDir, { recursive: true, force: true });
        }
    });
});

describe('Backup restore of a safety copy that fails mid-swap', () => {
    let user: TestUser;
    let homeDir: string;
    let mountId: string;
    let rootId: string;
    let copy: string;

    beforeAll(async () => {
        await getTestContext();
        user = await createTestUser(`safety-midswap-${RUN}@test.eigen.is`, PASSWORD, 'Safety Midswap');
        homeDir = join(TEST_DATA_DIR, 'home', user.id);
        mountId = await firstMountId(user.sessionToken, user.id);
        rootId = (
            await assertJson<DrivePath>(await authedRequest(user.sessionToken, `/drive/${user.id}/${mountId}/root`))
        ).id;
        await evictHome(user.id);
        copy = `${user.id}${PRE_RESTORE_SUFFIX}20200101-000000`;
        cpSync(homeDir, join(TEST_DATA_DIR, 'home', copy), { recursive: true });
        // Only the home as it stands holds this, so it tells the home from the copy.
        await driveUpload(user.sessionToken, user.id, mountId, rootId, new File(['live'], 'live.txt'));
    });

    afterAll(() => {
        rmSync(join(TEST_DATA_DIR, 'home', copy), { recursive: true, force: true });
    });

    async function rootNames(): Promise<string[]> {
        const items = await driveGetList(user.sessionToken, user.id, mountId, `folder/${rootId}`);
        return items.map((item) => item.name);
    }

    // The job undoes its own failure, so the next boot finds nothing to finish and the tabs nothing to reload for.
    test('a restore that fails at the install puts both folders back, and the next boot changes nothing', async () => {
        const FAILED = new Error('failed by the test');
        const epoch = getDataEpoch(user.id);
        let failed = false;
        const rename = nodeFs.renameSync;
        const renameSpy = spyOn(nodeFs, 'renameSync').mockImplementation((from, to) => {
            if (!failed && to === homeDir) {
                failed = true;
                throw FAILED;
            }
            rename(from, to);
        });
        try {
            expect(await rejectionOf(restoreSafetyCopy(user.id, copy, `safety-midswap-${Date.now()}`))).toBe(FAILED);
        } finally {
            renameSpy.mockRestore();
        }

        const homes = readdirSync(join(TEST_DATA_DIR, 'home')).sort();
        const besideHome = homes.filter((name) => name.startsWith(`${user.id}.`) || isRestoreStagingName(name));
        expect(besideHome).toEqual([copy]);
        expect(getDataEpoch(user.id)).toBe(epoch);
        expect(await rootNames()).toContain('live.txt');

        recoverRestoresAfterRestart();

        expect(readdirSync(join(TEST_DATA_DIR, 'home')).sort()).toEqual(homes);
        expect(await rootNames()).toContain('live.txt');
    });
});

describe('Backup safety copies of a home on the server bucket', () => {
    const backing = join(TEST_DATA_DIR, 'safety-default-s3-backing');
    let fake: FakeS3Server;
    // Kept to the end: a later whole-server backup would try its home on a bucket that is gone.
    let user: TestUser | undefined;
    let liveKeys: string[] = [];

    beforeAll(async () => {
        await getTestContext();
        fake = new FakeS3Server(new LocalStorage(backing));
        await updateServerSettings({ defaults: { mount: { s3Config: await fake.start() } } });
    });

    afterAll(async () => {
        if (user) {
            await deleteUserCompletely(user.id);
            await eventually(async () => {
                for (const key of liveKeys) if (await fake.store.exists(key)) return undefined;
                return true;
            }, 'the bucket deletes of the deleted user');
        }
        await updateServerSettings({ defaults: { mount: { s3Config: undefined } } });
        await fake.stop();
        rmSync(backing, { recursive: true, force: true });
    });

    test('deleting a copy of a default drive takes the objects only it names from the server bucket', async () => {
        user = await createTestUserOnStorage('s3', 'Safety Default S3');
        const root = await assertJson<DrivePath>(
            await authedRequest(user.sessionToken, `/drive/${user.id}/default/root`),
        );
        for (const name of ['kept.png', 'replaced.png']) {
            const file = new File([TEST_PNG_BYTES], name, { type: 'image/png' });
            await driveUpload(user.sessionToken, user.id, 'default', root.id, file);
        }
        await evictHome(user.id);
        const homeDir = join(TEST_DATA_DIR, 'home', user.id);
        const settings = JSON.parse(readFileSync(join(homeDir, 'settings.json'), 'utf8'));
        expect(settings.mounts.default.s3Config).toBeUndefined();
        liveKeys = fileKeysOf(join(homeDir, 'mounts', 'default', 'metadata.db'));
        expect(liveKeys).toHaveLength(2);

        // The copy names one object the live home still points at and one only it does.
        const copyDir = `${homeDir}${PRE_RESTORE_SUFFIX}20200101-000000`;
        cpSync(homeDir, copyDir, { recursive: true });
        const db = openMountMetadata(join(copyDir, 'mounts', 'default', 'metadata.db'));
        try {
            db.run("UPDATE paths SET file = 'copy-only.png' WHERE file = ?", [liveKeys[1]]);
        } finally {
            db.close();
        }
        await fake.store.write('copy-only.png', TEST_PNG_BYTES);

        await deleteSafetyCopy(copyDir, homeDir);

        expect(existsSync(copyDir)).toBe(false);
        expect(await fake.store.exists('copy-only.png')).toBe(false);
        for (const key of liveKeys) expect(await fake.store.exists(key)).toBe(true);
    });
});
