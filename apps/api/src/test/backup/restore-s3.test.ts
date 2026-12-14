import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DrivePath } from '@workspace/lib/types/drive';
import { packFolder } from '../../lib/backup/archive';
import { buildHomeFolderName, freeArtifactName, getBackupsDir } from '../../lib/backup/paths';
import { restoreHome } from '../../lib/backup/restore';
import { snapshotHome } from '../../lib/backup/snapshot-home';
import { getHome } from '../../lib/home/get-home';
import type { Mount } from '../../lib/mount/mount';
import { saveThumbnail } from '../../lib/shared/thumbnails';
import {
    createHomeFaultMount,
    registerFaultMount,
    settleContainer,
    unregisterFaultMount,
} from '../fault-storage-helpers';
import {
    assertJson,
    authedRequest,
    createTestUser,
    driveTrash,
    driveUpload,
    getTestContext,
    openMountMetadata,
    present,
    rejectionOf,
    TEST_DATA_DIR,
    TEST_PNG_BYTES,
} from '../setup';

const MOUNT_ID = 'restore-s3';
// The fake bucket, outside the home so a restore of the home folder never touches it.
const BACKING = join(TEST_DATA_DIR, 'restore-s3-backing');
const TEXT_BYTES = new TextEncoder().encode('a restored plain file, not a database');

type PendingRow = { storageKey: string; stagingPath: string; isDatabase: number };

function pendingUploadsOf(metadataPath: string): PendingRow[] {
    const db = openMountMetadata(metadataPath);
    try {
        return db.query<PendingRow, []>('SELECT storageKey, stagingPath, isDatabase FROM pending_uploads').all();
    } finally {
        db.close();
    }
}

// The key a restored row landed on. A restore onto a remote mount rekeys every row it carries
// (lib/backup/restore.ts), so the keys this file checks only exist once the restore has run.
function keyOf(metadataPath: string, pathId: string): string {
    const db = openMountMetadata(metadataPath);
    try {
        const row = db.query<{ file: string }, [string]>('SELECT file FROM paths WHERE id = ?').get(pathId);
        return present(row, `the paths row of ${pathId}`).file;
    } finally {
        db.close();
    }
}

function fileKeysOf(metadataPath: string): string[] {
    const db = openMountMetadata(metadataPath);
    try {
        // An s3 mount stores flat keys, so the key of a file row is its own `file` value.
        return db
            .query<{ file: string }, []>("SELECT file FROM paths WHERE type = 'file'")
            .all()
            .map((row) => row.file);
    } finally {
        db.close();
    }
}

async function bytesInBucket(mount: Mount, storageKey: string): Promise<Uint8Array | null> {
    // storage.read goes straight to the backing store — never the staged copy mount.readKey prefers.
    const file = mount.storage.read(storageKey);
    if (!(await file.exists())) return null;
    return new Uint8Array(await file.arrayBuffer());
}

describe('Backup restore of an s3 mount', () => {
    let userId: string;
    let token: string;
    let artifact: string;
    let metadataPath: string;
    let dataDbId: string;
    let pngId: string;
    let textId: string;
    let trashedId: string;
    let versionId: string;
    let thumbPath: string;

    // Restore onto an empty bucket, the shape of a restore onto a fresh server: every object has to be re-uploaded
    // from the archive, nothing may pass because it happened to still be there. Each restore rekeys every row.
    async function restoreOntoEmptyBucket() {
        rmSync(join(BACKING, MOUNT_ID), { recursive: true, force: true });
        // Gone with the bucket, so only the archive can put it back.
        rmSync(thumbPath, { force: true });

        await restoreHome(artifact, userId, `restore-s3-${crypto.randomUUID()}`);

        return {
            trashedKey: keyOf(metadataPath, trashedId),
            versionKey: keyOf(metadataPath, versionId),
            pngKey: keyOf(metadataPath, pngId),
            textKey: keyOf(metadataPath, textId),
            dataDbKey: keyOf(metadataPath, dataDbId),
        };
    }

    beforeAll(async () => {
        await getTestContext();
        ({ id: userId, sessionToken: token } = await createTestUser(
            `restore-s3-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Restore S3',
        ));

        mkdirSync(BACKING, { recursive: true });
        const home = await getHome(userId);
        const { mount } = await createHomeFaultMount(home, MOUNT_ID, BACKING);
        await mount.init();
        registerFaultMount(home.drive, mount);
        metadataPath = join(home.homeDir, 'mounts', MOUNT_ID, 'metadata.db');

        const root = await assertJson<DrivePath>(await authedRequest(token, `/drive/${userId}/${MOUNT_ID}/root`));
        const png = await driveUpload<DrivePath>(
            token,
            userId,
            MOUNT_ID,
            root.id,
            new File([TEST_PNG_BYTES], 'bucket.png', { type: 'image/png' }),
        );
        const text = await driveUpload<DrivePath>(
            token,
            userId,
            MOUNT_ID,
            root.id,
            new File([TEXT_BYTES], 'notes.txt', { type: 'text/plain' }),
        );
        const doc = await assertJson<DrivePath>(
            await authedRequest(token, `/drive/${userId}/${MOUNT_ID}/folder/${root.id}/create/doc`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fileName: 'Bucket Doc' }),
            }),
        );
        // A trashed file and a version snapshot: on this backend both are flat keys like any other
        // file, and both are archived under a path shape of their own (`.trash/…`, `…/versions/…`).
        const binned = await driveUpload<DrivePath>(
            token,
            userId,
            MOUNT_ID,
            root.id,
            new File([TEXT_BYTES], 'binned.txt', { type: 'text/plain' }),
        );
        expect(await assertJson<BulkResult>(await driveTrash(token, userId, MOUNT_ID, [binned.id]))).toEqual({
            failed: [],
        });
        const savedVersion = await assertJson<DrivePath>(
            await authedRequest(token, `/drive/${userId}/${MOUNT_ID}/file/${doc.id}/versions/save`, {
                method: 'POST',
            }),
        );

        // Thumbnails live beside the mount's data, not in the bucket, and nothing regenerates one.
        thumbPath = join(mount.thumbsDir, `${png.id}.webp`);
        expect(
            (
                await saveThumbnail(
                    mount.thumbsDir,
                    png.id,
                    Buffer.from(TEST_PNG_BYTES),
                    'image/png',
                    'bucket.png',
                    mount.downloads.signal,
                )
            )?.fileName,
        ).toBe(`${png.id}.webp`);

        await settleContainer(mount, doc.id);
        await mount.uploadQueue?.drain({ flushNow: true });

        dataDbId = present(await mount.getChildByName(doc.id, 'data.db'), 'the data.db of Bucket Doc').id;
        pngId = png.id;
        textId = text.id;
        trashedId = binned.id;
        versionId = savedVersion.id;
        expect(await bytesInBucket(mount, await mount.getStorageKey(png.id))).toEqual(TEST_PNG_BYTES);

        const staging = mkdtempSync(join(TEST_DATA_DIR, 'restore-s3-backup-'));
        const manifest = await snapshotHome(home, staging);
        expect(manifest.mounts.find((m) => m.id === MOUNT_ID)?.storageType).toBe('s3');
        artifact = freeArtifactName(userId, new Date());
        await packFolder(join(staging, buildHomeFolderName(userId)), join(getBackupsDir(), artifact));
        rmSync(staging, { recursive: true, force: true });
        unregisterFaultMount(home.drive, MOUNT_ID);
        await mount.closeAllDatabases();
    });

    afterAll(() => {
        rmSync(join(getBackupsDir(), artifact), { force: true });
        rmSync(BACKING, { recursive: true, force: true });
    });

    test('every file lands in staging with a pending upload', async () => {
        const { trashedKey, versionKey, pngKey, textKey, dataDbKey } = await restoreOntoEmptyBucket();
        const pending = pendingUploadsOf(metadataPath);
        expect(pending.map((row) => row.storageKey).sort()).toEqual(fileKeysOf(metadataPath).sort());
        const stagingDir = join(TEST_DATA_DIR, 'home', userId, 'mounts', MOUNT_ID, 'staging');
        for (const row of pending) expect(existsSync(join(stagingDir, row.stagingPath))).toBe(true);
        // The container's data.db is a database and keeps the queue's SQLite guard; the PNG and the
        // text file are plain files, and the guard would drop them before the PUT.
        expect(pending.find((row) => row.storageKey === dataDbKey)?.isDatabase).toBe(1);
        expect(pending.find((row) => row.storageKey === pngKey)?.isDatabase).toBe(0);
        expect(pending.find((row) => row.storageKey === textKey)?.isDatabase).toBe(0);
        // A trashed file and a version snapshot are file rows like any other: both are staged, and
        // the snapshot is a database while the trashed text file is not.
        expect(pending.find((row) => row.storageKey === trashedKey)?.isDatabase).toBe(0);
        expect(pending.find((row) => row.storageKey === versionKey)?.isDatabase).toBe(1);
        // The local data/ tree is not an s3 mount's storage; the bytes belong in the bucket.
        expect(existsSync(join(TEST_DATA_DIR, 'home', userId, 'mounts', MOUNT_ID, 'data'))).toBe(false);
        // thumbs/ sits beside that tree and survives it: the drive route serves thumbnails off the
        // local disk on every backend, and nothing regenerates one.
        expect(existsSync(thumbPath)).toBe(true);
    });

    test('the upload queue drains them to the bucket, plain files included', async () => {
        const { trashedKey, versionKey, pngKey, textKey, dataDbKey } = await restoreOntoEmptyBucket();
        const home = await getHome(userId);
        // A fresh Mount over the restored metadata.db and the same bucket: init reconciles the
        // pending rows and the queue drains them, exactly as it does after a server restart.
        // The bytes the restore staged from the archive, which the drain must put in the bucket as they are.
        const stagingDir = join(TEST_DATA_DIR, 'home', userId, 'mounts', MOUNT_ID, 'staging');
        const staged = new Map(
            pendingUploadsOf(metadataPath).map((row) => [
                row.storageKey,
                new Uint8Array(readFileSync(join(stagingDir, row.stagingPath))),
            ]),
        );
        const { mount: restored } = await createHomeFaultMount(home, MOUNT_ID, BACKING);
        await restored.init();
        try {
            await restored.uploadQueue?.drain({ flushNow: true });

            expect(await bytesInBucket(restored, pngKey)).toEqual(TEST_PNG_BYTES);
            expect(await bytesInBucket(restored, textKey)).toEqual(TEXT_BYTES);
            expect(await bytesInBucket(restored, trashedKey)).toEqual(TEXT_BYTES);
            expect(await bytesInBucket(restored, versionKey)).toEqual(
                present(staged.get(versionKey), 'the staged version'),
            );
            const dataDb = present(await bytesInBucket(restored, dataDbKey), 'the data.db in the bucket');
            expect(dataDb).toEqual(present(staged.get(dataDbKey), 'the staged data.db'));
            expect(new TextDecoder().decode(dataDb.subarray(0, 15))).toBe('SQLite format 3');
            expect(pendingUploadsOf(metadataPath)).toEqual([]);
        } finally {
            await restored.closeAllDatabases();
        }
    });

    test('a restore that failed midway runs again from the same artifact', async () => {
        const error = await rejectionOf(
            restoreHome(artifact, userId, `restore-s3-fail-${Date.now()}`, (step) => {
                if (step === 'mounts') throw new Error('interrupted mid-install');
            }),
        );
        expect(error.message).toContain('interrupted mid-install');

        await restoreHome(artifact, userId, `restore-s3-again-${Date.now()}`);
        const { mount: restored } = await createHomeFaultMount(await getHome(userId), MOUNT_ID, BACKING);
        await restored.init();
        try {
            await restored.uploadQueue?.drain({ flushNow: true });
            expect(pendingUploadsOf(metadataPath)).toEqual([]);
            expect(await bytesInBucket(restored, keyOf(metadataPath, pngId))).toEqual(TEST_PNG_BYTES);
            expect(await bytesInBucket(restored, keyOf(metadataPath, textId))).toEqual(TEXT_BYTES);
        } finally {
            await restored.closeAllDatabases();
        }
    });
});
