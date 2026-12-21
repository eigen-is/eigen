import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { PATHS } from '../../lib/config/paths';
import type { Mount } from '../../lib/mount/mount';
import { paths, pendingUploads } from '../../lib/mount/schema';
import { LocalStorage } from '../../lib/storage/local-storage';
import { FakeS3Server } from '../fake-s3-server';
import { createGetLocalDatabase, createS3MountConfig, openFaultMount } from '../fault-storage-helpers';
import { createTestMountConfig } from '../mount-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { eventually } from '../wait-test-helpers';

// A folder's delete and an emptied trash remove their objects in batches: one DeleteObjects per thousand keys on S3,
// one statement for the pending uploads of every key, and a thumbnail only where a row names one.

const TEST_DIR = join(TEST_DATA_DIR, 'batch-delete');
const OWNER_ID = 'test-owner-id';

type Seeded = { folderId: string; files: { id: string; key: string }[] };

// Rows and objects straight into the metadata and the store, as thousands of uploads would leave them.
async function seedFolder(mount: Mount, count: number, dataDir: string): Promise<Seeded> {
    const rootId = (await mount.getRootFolder()).id;
    const folderId = await mount.createFolder(rootId, `big-${crypto.randomUUID()}`);
    const files = Array.from({ length: count }, () => {
        const id = crypto.randomUUID();
        return { id, key: `${id}.bin` };
    });
    for (let start = 0; start < files.length; start += 500) {
        mount.db
            .insert(paths)
            .values(
                files.slice(start, start + 500).map(({ id, key }, i) => ({
                    id,
                    file: key,
                    name: `f-${start + i}.bin`,
                    type: 'file' as const,
                    parentId: folderId,
                    ownerId: OWNER_ID,
                    mimeType: 'application/octet-stream',
                    size: 1,
                })),
            )
            .run();
    }
    for (const { key } of files) writeFileSync(join(dataDir, key), 'x');
    return { folderId, files };
}

function pendingDeletes(mount: Mount) {
    const remove = spyOn(mount.db, 'delete');
    return () => remove.mock.calls.filter(([table]) => table === pendingUploads).length;
}

beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

describe('Batch delete on S3', () => {
    let fake: FakeS3Server;
    let mount: Mount;
    let bucketDir: string;

    async function openS3Mount(): Promise<void> {
        const id = `batch-${Math.random().toString(36).slice(2)}`;
        fake = new FakeS3Server(new LocalStorage(join(TEST_DIR, `bucket-${id}`)));
        bucketDir = join(TEST_DIR, `bucket-${id}`, PATHS.DRIVE.DATA_DIR);
        const s3Config = await fake.start();
        mount = await openFaultMount(
            OWNER_ID,
            TEST_DIR,
            { ...createS3MountConfig(id), s3Config },
            createGetLocalDatabase(TEST_DIR),
        );
        await mount.init();
    }

    afterEach(async () => {
        await mount.closeAllDatabases();
        await fake.stop();
    });

    test('a folder of 2,500 files goes in three DeleteObjects requests and one pending-uploads statement', async () => {
        await openS3Mount();
        const { folderId, files } = await seedFolder(mount, 2500, bucketDir);
        const staged = files.slice(0, 20).map(({ key }) => {
            const stagingPath = mount.uploadQueue?.newStagingPath() ?? '';
            writeFileSync(stagingPath, 'x');
            mount.db
                .insert(pendingUploads)
                .values({ storageKey: key, stagingPath: basename(stagingPath), enqueuedAt: 0, nextAttemptAt: 0 })
                .run();
            return stagingPath;
        });
        const deletesOfPending = pendingDeletes(mount);

        await mount.deletePath(folderId);

        expect(fake.batchDeletes.map((keys) => keys.length)).toEqual([1000, 1000, 500]);
        expect(fake.deletes.size).toBe(0);
        expect(deletesOfPending()).toBe(1);
        expect(mount.db.select().from(pendingUploads).all()).toEqual([]);
        for (const stagingPath of staged) expect(existsSync(stagingPath)).toBe(false);
        for (const { key } of files) expect(await fake.store.exists(key)).toBe(false);
    });

    test('a key the answer names in an Error stays behind and is logged, as a failed single delete is', async () => {
        await openS3Mount();
        const { folderId, files } = await seedFolder(mount, 5, bucketDir);
        const [refused, failed] = files;
        fake.faults.set(refused.key, 'deny');
        fake.faults.set(failed.key, 'fail');
        const warn = spyOn(console, 'warn');
        try {
            await mount.deletePath(folderId);
            const logged = warn.mock.calls
                .map((call) => call.join(' '))
                .filter((line) => line.includes('stays behind'));
            expect(logged).toHaveLength(2);
            expect(logged.some((line) => line.includes(refused.key))).toBe(true);
            expect(logged.some((line) => line.includes(failed.key))).toBe(true);
        } finally {
            warn.mockRestore();
            fake.heal();
        }
        expect(await fake.store.exists(refused.key)).toBe(true);
        expect(await fake.store.exists(failed.key)).toBe(true);
        for (const { key } of files.slice(2)) expect(await fake.store.exists(key)).toBe(false);
        expect(fake.batchDeletes).toHaveLength(1);
    });

    test('a bucket that is gone counts every key as deleted, as a single delete does', async () => {
        await openS3Mount();
        const { folderId, files } = await seedFolder(mount, 3, bucketDir);
        fake.faults.set(files[0].key, 'no-bucket');
        const warn = spyOn(console, 'warn');
        try {
            await mount.deletePath(folderId);
            expect(warn.mock.calls.some((call) => call.join(' ').includes('stays behind'))).toBe(false);
        } finally {
            warn.mockRestore();
            fake.heal();
        }
    });

    test('a request the provider sheds with a 503 SlowDown is sent again and deletes every key', async () => {
        await openS3Mount();
        const { folderId, files } = await seedFolder(mount, 3, bucketDir);
        fake.slowDowns.set(files[0].key, 1);
        const warn = spyOn(console, 'warn');
        try {
            await mount.deletePath(folderId);
            expect(warn.mock.calls.some((call) => call.join(' ').includes('stays behind'))).toBe(false);
        } finally {
            warn.mockRestore();
        }
        expect(fake.batchDeletes).toHaveLength(2);
        for (const { key } of files) expect(await fake.store.exists(key)).toBe(false);
    });

    test('a key XML cannot carry goes in a DELETE of its own, so the batch never names another key', async () => {
        await openS3Mount();
        // U+0001 rather than a Drive name's U+FFFF, which the disk behind the fake refuses on macOS.
        const key = `a${String.fromCharCode(1)}.bin`;
        for (const seeded of [key, 'a.bin', 'c.bin']) await fake.store.write(seeded, Buffer.from('x'));
        expect(await mount.storage.deleteMany([key, 'c.bin'])).toEqual([]);
        expect(fake.batchDeletes).toEqual([['c.bin']]);
        expect(await fake.store.exists(key)).toBe(false);
        expect(await fake.store.exists('a.bin')).toBe(true);
        expect(await fake.store.exists('c.bin')).toBe(false);
    });

    test('a mount close in the middle of a background delete waits for it, and every object goes', async () => {
        await openS3Mount();
        const { folderId, files } = await seedFolder(mount, 2500, bucketDir);
        for (const { key } of files) fake.faults.set(key, 'stall');
        const warn = spyOn(console, 'warn');
        try {
            mount.runInBackground('delete for good', async () => {
                await mount.deletePath(folderId);
            });
            await eventually(() => fake.heldCount > 0, 'the delete to hang');
            const closing = mount.closeAllDatabases();
            fake.heal();
            await closing;
            expect(warn.mock.calls.some((call) => call.join(' ').includes('stays behind'))).toBe(false);
        } finally {
            warn.mockRestore();
        }
        expect(fake.batchDeletes.map((keys) => keys.length)).toEqual([1000, 1000, 500]);
        for (const { key } of files) expect(await fake.store.exists(key)).toBe(false);
    });

    test('a cancel that throws, as on a closed metadata.db, fails the remove and logs every key', async () => {
        await openS3Mount();
        const { files } = await seedFolder(mount, 3, bucketDir);
        if (!mount.uploadQueue) throw new Error('an S3 mount has an upload queue');
        const cancel = spyOn(mount.uploadQueue, 'cancel').mockRejectedValue(new Error('database closed'));
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const failure = await rejectionOf(
                mount.removeObjects(files.map(({ id, key }) => ({ id, file: key, thumbnail: null }))),
            );
            expect(failure).toBeInstanceOf(Error);
            expect(warn.mock.calls.filter((call) => call.join(' ').includes('stays behind'))).toHaveLength(3);
        } finally {
            cancel.mockRestore();
            warn.mockRestore();
        }
    });

    test('a folder deleted for good takes the objects of a part trashed on its own from inside it', async () => {
        await openS3Mount();
        const { folderId, files } = await seedFolder(mount, 2, bucketDir);
        const [trashed, kept] = files;
        mount.db.update(paths).set({ inDocument: true }).where(eq(paths.id, trashed.id)).run();
        await mount.trashPath(trashed.id);

        await mount.deletePath(folderId);

        expect(await mount.getPath(trashed.id)).toBeNull();
        expect(fake.batchDeletes.flat().sort()).toEqual([trashed.key, kept.key].sort());
        expect(await fake.store.exists(trashed.key)).toBe(false);
    });

    test('a single file goes through the same DeleteObjects request', async () => {
        await openS3Mount();
        const { files } = await seedFolder(mount, 1, bucketDir);
        await mount.deletePath(files[0].id);
        expect(fake.batchDeletes).toEqual([[files[0].key]]);
        expect(await fake.store.exists(files[0].key)).toBe(false);
    });
});

describe('Batch delete on local-key', () => {
    test('removes every object of a folder, and the thumbnail only of a row that names one', async () => {
        const mount = await openFaultMount(
            OWNER_ID,
            TEST_DIR,
            createTestMountConfig(`local-key-${Math.random().toString(36).slice(2)}`, 'local-key'),
            createGetLocalDatabase(TEST_DIR),
        );
        await mount.init();
        try {
            const { folderId, files } = await seedFolder(mount, 300, mount.dataDir);
            const [withThumb, withoutThumb] = files;
            mount.db
                .update(paths)
                .set({ thumbnail: `${withThumb.id}.webp` })
                .where(eq(paths.id, withThumb.id))
                .run();
            const thumb = (id: string) => join(mount.thumbsDir, `${id}.webp`);
            writeFileSync(thumb(withThumb.id), 'w');
            // A stray file no row names is not looked for.
            writeFileSync(thumb(withoutThumb.id), 'w');

            await mount.deletePath(folderId);

            for (const { key } of files) expect(await mount.storage.exists(key)).toBe(false);
            expect(existsSync(thumb(withThumb.id))).toBe(false);
            expect(existsSync(thumb(withoutThumb.id))).toBe(true);
        } finally {
            await mount.closeAllDatabases();
        }
    });

    test('an emptied trash removes the objects of each folder in it', async () => {
        const mount = await openFaultMount(
            OWNER_ID,
            TEST_DIR,
            createTestMountConfig(`local-key-${Math.random().toString(36).slice(2)}`, 'local-key'),
            createGetLocalDatabase(TEST_DIR),
        );
        await mount.init();
        try {
            const { folderId, files } = await seedFolder(mount, 50, mount.dataDir);
            await mount.trashPath(folderId);
            await mount.removeObjects((await mount.permanentlyDeleteFromTrash(folderId)) ?? []);
            for (const { key } of files) expect(await mount.storage.exists(key)).toBe(false);
        } finally {
            await mount.closeAllDatabases();
        }
    });
});
