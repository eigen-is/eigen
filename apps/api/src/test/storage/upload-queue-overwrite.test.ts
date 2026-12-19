import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Mount } from '../../lib/mount/mount';
import type { UploadQueue } from '../../lib/mount/upload-queue';
import type { FaultStorage } from '../fault-storage-helpers';
import { createFaultMount, passPutDeadline, pendingUploadCount } from '../fault-storage-helpers';
import { overwriteFile, seedFile } from '../mount-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { eventually } from '../wait-test-helpers';

// An overwrite of a file whose upload is still queued, as every file of a restore onto an s3 mount is until the
// queue drains. The older pending bytes must never land over the overwrite, nor be read in its place.

const TEST_DIR = join(TEST_DATA_DIR, 'upload-queue-overwrite');
const OWNER_ID = 'test-owner-id';
const RESTORED = Buffer.from('restored-bytes');
const OVERWRITE = Buffer.from('the-user-overwrite');

const opened: { mount: Mount; fault: FaultStorage }[] = [];

beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
// A parked PUT would keep a queue's close waiting, so each lands first.
afterEach(async () => {
    for (const { fault } of opened) await fault.landAllRemaining();
    for (const { mount } of opened) await mount.closeAllDatabases().catch(() => {});
    opened.length = 0;
});
afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

async function openMount(id: string): Promise<{ mount: Mount; fault: FaultStorage; queue: UploadQueue }> {
    const { mount, fault } = await createFaultMount(OWNER_ID, TEST_DIR, id);
    opened.push({ mount, fault });
    await mount.init();
    if (!mount.uploadQueue) throw new Error('an s3 mount has an upload queue');
    return { mount, fault, queue: mount.uploadQueue };
}

async function seedReport(mount: Mount): Promise<{ fileId: string; key: string }> {
    const root = await mount.getRootFolder();
    if (!root) throw new Error('the mount has a root');
    const stored = Buffer.from('stored-before-the-restore');
    const fileId = await seedFile(mount, root.id, 'report.txt', 'text/plain', stored.length, stored);
    return { fileId, key: await mount.getStorageKey(fileId) };
}

// The restored bytes the queue owes the bucket, staged as a restore stages a plain file.
function stageRestored(queue: UploadQueue, key: string): void {
    const staging = queue.newStagingPath();
    writeFileSync(staging, RESTORED);
    queue.enqueueStaged(key, staging, false);
}

async function readText(mount: Mount, fileId: string): Promise<string> {
    return new TextDecoder().decode((await mount.readBytes(fileId)) ?? new ArrayBuffer(0));
}

// The bucket holds the overwrite, the mount reads it, and the row's hash names the stored bytes.
async function expectOverwriteStored(mount: Mount, fileId: string, key: string): Promise<void> {
    const stored = await mount.storage.read(key).bytes();
    expect(new TextDecoder().decode(stored)).toBe(OVERWRITE.toString());
    expect(await readText(mount, fileId)).toBe(OVERWRITE.toString());
    expect((await mount.getPath(fileId))?.hash).toBe(sha256(stored));
    expect(pendingUploadCount(mount)).toBe(0);
}

describe('an overwrite of a key with a pending upload', () => {
    test('the overwrite is read at once and stays in the bucket after the drain', async () => {
        const { mount, fault, queue } = await openMount('pending');
        const { fileId, key } = await seedReport(mount);
        fault.failNextWrites = 1;
        stageRestored(queue, key);
        await queue.drain();
        expect(pendingUploadCount(mount)).toBe(1);

        await overwriteFile(mount, fileId, OVERWRITE);
        expect(await readText(mount, fileId)).toBe(OVERWRITE.toString());

        await queue.drain({ flushNow: true });
        await expectOverwriteStored(mount, fileId, key);
    });

    test('a PUT of the restored bytes on the wire lands before the overwrite', async () => {
        const { mount, fault, queue } = await openMount('in-flight');
        const { fileId, key } = await seedReport(mount);
        fault.parkWrites = true;
        stageRestored(queue, key);
        await eventually(() => fault.parkedCount === 1, 'the restored PUT to park');
        fault.parkWrites = false;

        await overwriteFile(mount, fileId, OVERWRITE);
        expect(await readText(mount, fileId)).toBe(OVERWRITE.toString());

        await fault.releaseOldestParked();
        await queue.drain({ flushNow: true });
        await expectOverwriteStored(mount, fileId, key);
    });

    test('a timed-out PUT of the restored bytes that lands late is repaired', async () => {
        const { mount, fault, queue } = await openMount('orphan');
        const { fileId, key } = await seedReport(mount);
        fault.parkWrites = true;
        await passPutDeadline(
            () => stageRestored(queue, key),
            () => fault.parkedCount === 1,
        );
        await queue.drain();
        // The retry acks the restored bytes while the timed-out PUT is still unsettled.
        fault.parkWrites = false;
        await queue.drain({ flushNow: true });
        expect(pendingUploadCount(mount)).toBe(0);

        await overwriteFile(mount, fileId, OVERWRITE);
        await queue.drain({ flushNow: true });
        await fault.releaseOldestParked();
        await eventually(
            async () => (await mount.storage.read(key).text()) === OVERWRITE.toString(),
            'the overwrite to land',
        );
        await queue.drain({ flushNow: true });
        await expectOverwriteStored(mount, fileId, key);
    });

    test('a restart before the drain uploads the overwrite', async () => {
        const first = await openMount('restart');
        const { fileId, key } = await seedReport(first.mount);
        first.fault.failNextWrites = 1;
        stageRestored(first.queue, key);
        await first.queue.drain();
        // The process stops its queue, so the next PUT of the key is the restarted queue's replay.
        await first.queue.close(0);

        await overwriteFile(first.mount, fileId, OVERWRITE);

        const second = await openMount('restart');
        await second.queue.drain({ flushNow: true });
        await expectOverwriteStored(second.mount, fileId, key);
    });
});
