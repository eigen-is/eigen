import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DrivePath } from '@workspace/lib/types/drive';
import { sql } from 'drizzle-orm';
import type { DatabaseConfig, SchemaType } from '../../lib/core';
import { ManagedDatabase } from '../../lib/core';
import { Mount } from '../../lib/mount/mount';
import { setFileSize } from '../../lib/mount/sizes';
import * as tempFiles from '../../lib/mount/temp-files';
import { LocalStorage, S3Storage, writeTempWithHash } from '../../lib/storage';
import { VERSIONS_FOLDER_NAME } from '../../lib/versioning/versions-folder';
import { FakeS3Server } from '../fake-s3-server';
import { createS3MountConfig, FaultStorage, openFaultMount, passPutDeadline } from '../fault-storage-helpers';
import { createTestMountConfig, overwriteFile, seedFile, TEST_ACTOR } from '../mount-test-helpers';

const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-mount-copy-${Date.now()}`);
const OWNER_ID = 'test-owner-copy';

function createGetLocalDatabase(baseDir: string) {
    return async <S extends SchemaType>(
        config: DatabaseConfig<S>,
        relativePath: string,
    ): Promise<ManagedDatabase<S>> => {
        const fullPath = join(baseDir, relativePath);
        const db = new ManagedDatabase(config, fullPath);
        await db.open(0);
        return db;
    };
}

beforeAll(() => {
    mkdirSync(TEST_DIR, { recursive: true });
});

afterAll(() => {
    try {
        rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
});

describe('Mount.copyPath', () => {
    let mount: Mount;
    let rootId: string;
    // Drive passes the cleanup that trashes what others put in a failed copy. These copies hold only their own paths.
    const discard = (pathId: string): Promise<void> => mount.deletePath(pathId);

    beforeAll(async () => {
        const config = createTestMountConfig('test-copy', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        const root = await mount.getRootFolder();
        rootId = root!.id;
    });

    test('copies a file with a new name', async () => {
        const data = Buffer.from('hello copy');
        const fileId = await seedFile(mount, rootId, 'orig.txt', 'text/plain', data.length, data);
        const { path: copied } = await mount.copyPath(
            mount,
            await mount.listCopy(await mount.getActivePath(fileId)),
            rootId,
            'orig-copy.txt',
            discard,
            TEST_ACTOR,
        );
        expect(copied.id).not.toBe(fileId);
        expect(copied.name).toBe('orig-copy.txt');
        expect(copied.size).toBe(data.length);
        expect(copied.hash).toBe((await mount.getPath(fileId))!.hash);
        const bytes = await (await mount.readFile(copied.id))!.text();
        expect(bytes).toBe('hello copy');
    });

    test('copies a folder with children', async () => {
        const folderId = await mount.createFolder(rootId, 'src-folder');
        const childId = await seedFile(mount, folderId, 'a.txt', 'text/plain', 3, Buffer.from('abc'));
        const { path: copied } = await mount.copyPath(
            mount,
            await mount.listCopy(await mount.getActivePath(folderId)),
            rootId,
            'dst-folder',
            discard,
            TEST_ACTOR,
        );
        const children = await mount.listFolder(copied.id);
        expect(children).toHaveLength(1);
        expect(children[0]!.name).toBe('a.txt');
        expect(children[0]!.id).not.toBe(childId);
        const bytes = await (await mount.readFile(children[0]!.id))!.text();
        expect(bytes).toBe('abc');
    });

    test('copies the source thumbnail and its dimensions', async () => {
        const data = Buffer.from('png-bytes');
        const fileId = await seedFile(mount, rootId, 'photo.png', 'image/png', data.length, data);
        await Bun.write(join(mount.thumbsDir, `${fileId}.webp`), 'thumb-bytes');
        await mount.updatePath(fileId, { thumbnail: `${fileId}.webp`, details: { width: 12, height: 8 } });

        const { path: copied } = await mount.copyPath(
            mount,
            await mount.listCopy(await mount.getActivePath(fileId)),
            rootId,
            'photo-copy.png',
            discard,
            TEST_ACTOR,
        );
        expect(copied.thumbnail).toBe(`${copied.id}.webp`);
        expect(await Bun.file(join(mount.thumbsDir, `${copied.id}.webp`)).text()).toBe('thumb-bytes');
        expect(copied.details?.width).toBe(12);
        expect(copied.details?.height).toBe(8);
    });

    // The queue unlinks a staged copy once its upload lands, which can happen between the check and the open.
    test('copies the stored bytes when the staged copy it found is gone at the open', async () => {
        const data = Buffer.from('stored bytes');
        const fileId = await seedFile(mount, rootId, 'staged.txt', 'text/plain', data.length, data);
        const tree = await mount.listCopy(await mount.getActivePath(fileId));
        const staged = spyOn(mount, 'pendingStagedCopy').mockReturnValue(join(TEST_DIR, 'unlinked-staged-copy'));
        const copy = mount.copyPath(mount, tree, rootId, 'staged-copy.txt', discard, TEST_ACTOR);
        const { path: copied } = await copy.finally(() => staged.mockRestore());
        expect(copied.hash).toBe((await mount.getPath(fileId))!.hash);
        expect(await (await mount.readFile(copied.id))!.text()).toBe('stored bytes');
    });

    // A copy into another mount reads through the source mount and writes into this one. The history row names the
    // source's owner and mount, not the target's.
    test('copies a thumbnailed file from another mount', async () => {
        const otherDir = `${TEST_DIR}-other`;
        mkdirSync(otherDir, { recursive: true });
        const source = await Mount.open(
            'test-owner-copy-source',
            otherDir,
            createTestMountConfig('test-copy-source', 'local-key'),
            createGetLocalDatabase(otherDir),
        );
        await source.init();
        try {
            const sourceRoot = await source.getRootFolder();
            const data = Buffer.from('png-bytes');
            const fileId = await seedFile(source, sourceRoot!.id, 'far.png', 'image/png', data.length, data);
            await Bun.write(join(source.thumbsDir, `${fileId}.webp`), 'far-thumb');
            await source.updatePath(fileId, { thumbnail: `${fileId}.webp`, details: { width: 7, height: 9 } });

            const { path: copied } = await mount.copyPath(
                source,
                await source.listCopy(await source.getActivePath(fileId)),
                rootId,
                'far-copy.png',
                discard,
                TEST_ACTOR,
            );
            expect(await (await mount.readFile(copied.id))!.text()).toBe('png-bytes');
            expect(copied.thumbnail).toBe(`${copied.id}.webp`);
            expect(await Bun.file(join(mount.thumbsDir, `${copied.id}.webp`)).text()).toBe('far-thumb');
            expect(copied.details).toEqual({ width: 7, height: 9 });
            expect(mount.history.list(copied.id).map((event) => [event.eventType, event.details])).toEqual([
                ['copied', null],
            ]);
        } finally {
            await source.closeAllDatabases();
            rmSync(otherDir, { recursive: true, force: true });
        }
    });

    test('copies a file whose thumbnail file is gone, details and all', async () => {
        const data = Buffer.from('png-bytes');
        const fileId = await seedFile(mount, rootId, 'stale.png', 'image/png', data.length, data);
        await mount.updatePath(fileId, { thumbnail: `${fileId}.webp`, details: { width: 4, height: 2 } });

        const { path: copied } = await mount.copyPath(
            mount,
            await mount.listCopy(await mount.getActivePath(fileId)),
            rootId,
            'stale-copy.png',
            discard,
            TEST_ACTOR,
        );
        expect(copied.thumbnail).toBeNull();
        expect(existsSync(join(mount.thumbsDir, `${copied.id}.webp`))).toBe(false);
        expect(copied.details?.width).toBe(4);
        expect(copied.details?.height).toBe(2);
    });

    test('copies the details of a file that never had a thumbnail', async () => {
        const data = Buffer.from('mp3-bytes');
        const fileId = await seedFile(mount, rootId, 'song.mp3', 'audio/mpeg', data.length, data);
        await mount.updatePath(fileId, { details: { duration: 42 } });

        const { path: copied } = await mount.copyPath(
            mount,
            await mount.listCopy(await mount.getActivePath(fileId)),
            rootId,
            'song-copy.mp3',
            discard,
            TEST_ACTOR,
        );
        expect(copied.details?.duration).toBe(42);
    });

    test('leaves the details that belong to the source row behind', async () => {
        const data = Buffer.from('png-bytes');
        const fileId = await seedFile(mount, rootId, 'upload.png', 'image/png', data.length, data);
        await mount.updatePath(fileId, { details: { originalName: 'holiday.png', width: 3 } });

        const { path: copied } = await mount.copyPath(
            mount,
            await mount.listCopy(await mount.getActivePath(fileId)),
            rootId,
            'upload-copy.png',
            discard,
            TEST_ACTOR,
        );
        expect(copied.details?.width).toBe(3);
        expect(copied.details?.originalName).toBeUndefined();
    });

    // The listing can be a while ago. The copy reads the source row again, so a thumbnail made since comes along.
    test('copies the thumbnail and details the source got after the listing', async () => {
        const data = Buffer.from('png-bytes');
        const fileId = await seedFile(mount, rootId, 'late.png', 'image/png', data.length, data);
        const tree = await mount.listCopy(await mount.getActivePath(fileId));
        await Bun.write(join(mount.thumbsDir, `${fileId}.webp`), 'late-thumb');
        await mount.updatePath(fileId, { thumbnail: `${fileId}.webp`, details: { width: 5, height: 6 } });

        const { path: copied } = await mount.copyPath(mount, tree, rootId, 'late-copy.png', discard, TEST_ACTOR);
        expect(copied.thumbnail).toBe(`${copied.id}.webp`);
        expect(await Bun.file(join(mount.thumbsDir, `${copied.id}.webp`)).text()).toBe('late-thumb');
        expect(copied.details?.width).toBe(5);
        expect(copied.details?.height).toBe(6);
    });

    test('stops at a source trashed after the listing', async () => {
        const data = Buffer.from('gone-soon');
        const fileId = await seedFile(mount, rootId, 'trashed.txt', 'text/plain', data.length, data);
        const tree = await mount.listCopy(await mount.getActivePath(fileId));
        await mount.trashPath(fileId);

        await expect(
            mount.copyPath(mount, tree, rootId, 'trashed-copy.txt', discard, TEST_ACTOR),
        ).rejects.toMatchObject({
            status: 404,
        });
        expect(await mount.getChildByName(rootId, 'trashed-copy.txt')).toBeNull();
    });

    test('copies a folder with a thumbnailed child', async () => {
        const folderId = await mount.createFolder(rootId, 'album');
        const data = Buffer.from('png-bytes');
        const childId = await seedFile(mount, folderId, 'inside.png', 'image/png', data.length, data);
        await Bun.write(join(mount.thumbsDir, `${childId}.webp`), 'child-thumb');
        await mount.updatePath(childId, { thumbnail: `${childId}.webp` });

        const { path: copied } = await mount.copyPath(
            mount,
            await mount.listCopy(await mount.getActivePath(folderId)),
            rootId,
            'album-copy',
            discard,
            TEST_ACTOR,
        );
        const child = (await mount.listFolder(copied.id))[0]!;
        expect(child.thumbnail).toBe(`${child.id}.webp`);
        expect(await Bun.file(join(mount.thumbsDir, `${child.id}.webp`)).text()).toBe('child-thumb');
    });

    test('copying a doc container skips the versions/ folder', async () => {
        // Build a container-shaped dir: type 'doc' with data.db + versions/
        const docId = await mount.createFolder(rootId, 'My Doc.eigendoc', 'doc');
        await seedFile(mount, docId, 'data.db', 'application/octet-stream', 4, Buffer.from('YJS!'));
        const versionsId = await mount.createFolder(docId, VERSIONS_FOLDER_NAME);
        await seedFile(mount, versionsId, '2020.db', 'application/octet-stream', 3, Buffer.from('old'));

        const { path: copied } = await mount.copyPath(
            mount,
            await mount.listCopy(await mount.getActivePath(docId)),
            rootId,
            'My Doc copy.eigendoc',
            discard,
            TEST_ACTOR,
        );
        expect(copied.type).toBe('doc');
        const children = await mount.listFolder(copied.id);
        const names = children.map((c) => c.name).sort();
        expect(names).toEqual(['data.db']);
    });
});

// A copy's row holds the hash of the bytes it wrote, never its source row's.
describe.each(['local', 'local-key'] as const)('a copied file on %s', (storageType) => {
    let mount: Mount;
    let rootId: string;
    const discard = (pathId: string): Promise<void> => mount.deletePath(pathId);
    const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

    beforeAll(async () => {
        const dir = join(TEST_DIR, `hash-${storageType}`);
        mount = await Mount.open(
            OWNER_ID,
            dir,
            createTestMountConfig(`hash-${storageType}`, storageType),
            createGetLocalDatabase(dir),
        );
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    afterAll(() => mount.closeAllDatabases());

    async function copyOf(pathId: string, name: string): Promise<DrivePath> {
        const tree = await mount.listCopy(await mount.getActivePath(pathId));
        return (await mount.copyPath(mount, tree, rootId, name, discard, TEST_ACTOR)).path;
    }

    async function expectHashOfOwnBytes(copied: DrivePath): Promise<void> {
        const bytes = new Uint8Array((await mount.readBytes(copied.id)) ?? new ArrayBuffer(0));
        expect([copied.hash, copied.size]).toEqual([sha256(bytes), bytes.length]);
    }

    test('holds the hash and size of its bytes', async () => {
        const data = Buffer.from('copied bytes');
        const fileId = await seedFile(mount, rootId, 'plain.txt', 'text/plain', data.length, data);
        await expectHashOfOwnBytes(await copyOf(fileId, 'plain-copy.txt'));
    });

    test('gets a hash when its source has none', async () => {
        const data = Buffer.from('never hashed');
        const fileId = await seedFile(mount, rootId, 'unhashed.txt', 'text/plain', data.length, data);
        mount.db.run(sql`UPDATE paths SET hash = NULL WHERE id = ${fileId}`);
        await expectHashOfOwnBytes(await copyOf(fileId, 'unhashed-copy.txt'));
    });

    test('holds the hash of its bytes when its source row names other bytes', async () => {
        const data = Buffer.from('true bytes');
        const fileId = await seedFile(mount, rootId, 'stale.txt', 'text/plain', data.length, data);
        mount.db.run(sql`UPDATE paths SET hash = ${sha256(Buffer.from('older'))} WHERE id = ${fileId}`);
        await expectHashOfOwnBytes(await copyOf(fileId, 'stale-copy.txt'));
    });

    test("of a document's data.db whose hash is stale holds the hash of its bytes", async () => {
        const docId = await mount.createFolder(rootId, `Stale ${storageType}.eigendoc`, 'doc');
        const dataDbId = await seedFile(mount, docId, 'data.db', 'application/octet-stream', 4, Buffer.from('YJS!'));
        mount.db.run(sql`UPDATE paths SET hash = ${sha256(Buffer.from('older'))} WHERE id = ${dataDbId}`);
        const copiedDoc = await copyOf(docId, `Stale ${storageType} copy.eigendoc`);
        const copiedDataDb = await mount.getChildByName(copiedDoc.id, 'data.db');
        await expectHashOfOwnBytes(await mount.getActivePath(copiedDataDb?.id ?? ''));
    });

    // The overwrite starts at every microtask of the copy, so it lands before, during and after the copy's read. Its
    // bytes land in one synchronous step, so no disk write hides the steps around it.
    test('racing an overwrite of its source holds the hash of its bytes', async () => {
        const fileId = await seedFile(mount, rootId, 'raced.txt', 'text/plain', 6, Buffer.from('before'));
        const upload = spyOn(tempFiles, 'uploadFromTemp').mockImplementation(async (mount, storageKey, tempId) => {
            copyFileSync(mount.getTempPath(tempId), mount.storage.read(storageKey).name ?? '');
        });
        try {
            for (let ticks = 0; ticks < 60; ticks++) {
                const next = Buffer.from(`after ${ticks}`);
                const tempId = crypto.randomUUID();
                const { size, hash } = await writeTempWithHash(mount.getTempPath(tempId), next);
                try {
                    const copying = copyOf(fileId, `raced-copy-${ticks}.txt`);
                    for (let tick = 0; tick < ticks; tick++) await Promise.resolve();
                    const [copied] = await Promise.all([copying, mount.writeFileFromTemp(fileId, tempId, size, hash)]);
                    await expectHashOfOwnBytes(copied);
                } finally {
                    await mount.cleanupTemp(tempId);
                }
            }
        } finally {
            upload.mockRestore();
        }
    });

    test('of a source whose bytes are gone answers 410', async () => {
        const data = Buffer.from('lost');
        const fileId = await seedFile(mount, rootId, 'lost.txt', 'text/plain', data.length, data);
        await mount.storage.delete(await mount.getStorageKey(fileId));
        await expect(copyOf(fileId, 'lost-copy.txt')).rejects.toMatchObject({ status: 410 });
        expect(await mount.getChildByName(rootId, 'lost-copy.txt')).toBeNull();
    });

    // The bytes can go after the existence check, such as with a folder's delete, which takes no lock on its files.
    test('of a source whose bytes go during the read answers 410', async () => {
        const data = Buffer.from('lost late');
        const fileId = await seedFile(mount, rootId, 'lost-late.txt', 'text/plain', data.length, data);
        const read = spyOn(mount.storage, 'read').mockReturnValueOnce(Bun.file(join(TEST_DIR, 'never-written')));
        try {
            await expect(copyOf(fileId, 'lost-late-copy.txt')).rejects.toMatchObject({ status: 410 });
        } finally {
            read.mockRestore();
        }
    });
});

// Within one s3 mount a file the queue owes nothing is copied by the bucket itself; anything else is read and hashed.
describe('a copied file on s3', () => {
    let fake: FakeS3Server;
    let mount: Mount;
    let bucket: S3Storage;
    let rootId: string;
    const discard = (pathId: string): Promise<void> => mount.deletePath(pathId);
    const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

    async function s3Mount(id: string, server: FakeS3Server): Promise<Mount> {
        const dir = join(TEST_DIR, id);
        const s3 = await openFaultMount(
            OWNER_ID,
            dir,
            { ...createS3MountConfig(id), s3Config: await server.start() },
            createGetLocalDatabase(dir),
        );
        await s3.init();
        return s3;
    }

    beforeAll(async () => {
        fake = new FakeS3Server(new LocalStorage(join(TEST_DIR, 's3-backing')));
        mount = await s3Mount('copy-s3', fake);
        if (mount.config.s3Config) bucket = new S3Storage(mount.config.s3Config);
        rootId = (await mount.getRootFolder()).id;
    });

    afterAll(async () => {
        fake.heal();
        await mount.closeAllDatabases();
        await fake.stop();
    });

    async function copyOf(source: Mount, pathId: string, name: string): Promise<DrivePath> {
        const tree = await source.listCopy(await source.getActivePath(pathId));
        return (await mount.copyPath(source, tree, rootId, name, discard, TEST_ACTOR)).path;
    }

    async function expectHashOfOwnBytes(copied: DrivePath, text: string): Promise<void> {
        const bytes = new Uint8Array((await mount.readBytes(copied.id)) ?? new ArrayBuffer(0));
        expect(new TextDecoder().decode(bytes)).toBe(text);
        expect([copied.hash, copied.size]).toEqual([sha256(bytes), bytes.length]);
    }

    // The bucket copies the object as it is, so the copy's row takes no hash from its source's.
    test('within its mount is copied by the bucket with no hash, its bytes never read', async () => {
        const data = Buffer.from('copied in the bucket');
        const fileId = await seedFile(mount, rootId, 'in-bucket.txt', 'text/plain', data.length, data);
        const sourceKey = await mount.getStorageKey(fileId);
        const copied = await copyOf(mount, fileId, 'in-bucket-copy.txt');
        expect(fake.copies).toContainEqual([sourceKey, await mount.getStorageKey(copied.id)]);
        expect(fake.gets.get(sourceKey)).toBeUndefined();
        expect([copied.hash, copied.size]).toEqual([null, data.length]);
        expect(await (await mount.readFile(copied.id))?.text()).toBe('copied in the bucket');
    });

    test('whose object is gone answers 410 and leaves no row and no object', async () => {
        const data = Buffer.from('gone');
        const fileId = await seedFile(mount, rootId, 'gone.txt', 'text/plain', data.length, data);
        await fake.store.delete(await mount.getStorageKey(fileId));
        const before = await bucket.list();
        await expect(copyOf(mount, fileId, 'gone-copy.txt')).rejects.toMatchObject({ status: 410 });
        expect(await mount.getChildByName(rootId, 'gone-copy.txt')).toBeNull();
        expect(await bucket.list()).toEqual(before);
    });

    test.each(['copy-error', 'copy-fail'] as const)(
        'refused by the bucket with %s answers 503 and leaves no row and no object',
        async (fault) => {
            const data = Buffer.from('refused');
            const fileId = await seedFile(mount, rootId, `${fault}.txt`, 'text/plain', data.length, data);
            fake.faults.set(await mount.getStorageKey(fileId), fault);
            const before = await bucket.list();
            await expect(copyOf(mount, fileId, `${fault}-copy.txt`)).rejects.toMatchObject({ status: 503 });
            expect(await mount.getChildByName(rootId, `${fault}-copy.txt`)).toBeNull();
            expect(await bucket.list()).toEqual(before);
            fake.heal();
        },
    );

    // The row's hash may name other bytes than the staged copy's, so the staged bytes are hashed on their way.
    test('whose newer bytes are still staged copies and hashes those bytes', async () => {
        const data = Buffer.from('stored bytes');
        const fileId = await seedFile(mount, rootId, 'staged.txt', 'text/plain', data.length, data);
        const storageKey = await mount.getStorageKey(fileId);
        const queue = mount.uploadQueue;
        if (!queue) throw new Error('an s3 mount has an upload queue');
        fake.faults.set(storageKey, 'fail-put');
        const staged = Buffer.from('staged newer bytes');
        const stagingPath = queue.newStagingPath();
        await Bun.write(stagingPath, staged);
        setFileSize(mount, fileId, { size: staged.length, hash: sha256(Buffer.from('other bytes')) });
        queue.enqueueStaged(storageKey, stagingPath, false);
        const copies = fake.copies.length;
        const copied = await copyOf(mount, fileId, 'staged-copy.txt');
        expect(fake.copies).toHaveLength(copies);
        await expectHashOfOwnBytes(copied, 'staged newer bytes');
        fake.heal();
    });

    // A timed-out PUT of older bytes can land after a newer PUT acked the bytes the row hashes, so the bucket's object
    // is not the row's until the queue uploads the acked bytes again.
    test('whose older bytes a timed-out PUT landed copies and hashes those bytes', async () => {
        const dir = join(TEST_DIR, 'copy-s3-orphan');
        const { s3Config } = mount.config;
        if (!s3Config) throw new Error('an s3 mount has its bucket');
        const fault = new BucketFaultStorage(new S3Storage(s3Config));
        const source = await openFaultMount(
            OWNER_ID,
            dir,
            { ...createS3MountConfig('copy-s3-orphan'), s3Config },
            createGetLocalDatabase(dir),
            { storage: fault },
        );
        await source.init();
        try {
            const queue = source.uploadQueue;
            if (!queue) throw new Error('an s3 mount has an upload queue');
            const sourceRoot = (await source.getRootFolder()).id;
            const stored = Buffer.from('stored bytes');
            const fileId = await seedFile(source, sourceRoot, 'orphan.txt', 'text/plain', stored.length, stored);
            await queue.drain({ flushNow: true });
            const key = await source.getStorageKey(fileId);
            fault.parkWrites = true;
            await passPutDeadline(
                () => {
                    const staging = queue.newStagingPath();
                    writeFileSync(staging, 'older bytes');
                    queue.enqueueStaged(key, staging, false);
                },
                () => fault.parkedCount === 1,
            );
            await queue.drain();
            fault.parkWrites = false;
            await overwriteFile(source, fileId, Buffer.from('newer bytes'));
            await queue.drain({ flushNow: true });
            const orphan = await fault.waitForParked((parked) => parked.key === key);
            await orphan.commit();

            const tree = await source.listCopy(await source.getActivePath(fileId));
            const drop = (pathId: string): Promise<void> => source.deletePath(pathId);
            const { path: copied } = await source.copyPath(
                source,
                tree,
                sourceRoot,
                'orphan-copy.txt',
                drop,
                TEST_ACTOR,
            );
            const bytes = new Uint8Array((await source.readBytes(copied.id)) ?? new ArrayBuffer(0));
            orphan.respond();
            expect(copied.hash).toBe(sha256(bytes));
        } finally {
            await fault.landAllRemaining();
            await source.closeAllDatabases();
        }
    });

    test('from another s3 mount reads and hashes its bytes', async () => {
        const otherFake = new FakeS3Server(new LocalStorage(join(TEST_DIR, 's3-other-backing')));
        const other = await s3Mount('copy-s3-other', otherFake);
        try {
            const data = Buffer.from('from afar');
            const otherRoot = (await other.getRootFolder()).id;
            const fileId = await seedFile(other, otherRoot, 'far.txt', 'text/plain', data.length, data);
            const copies = fake.copies.length;
            const copied = await copyOf(other, fileId, 'far-copy.txt');
            expect([fake.copies.length, otherFake.copies.length]).toEqual([copies, 0]);
            expect(otherFake.gets.get(await other.getStorageKey(fileId))).toBe(1);
            await expectHashOfOwnBytes(copied, 'from afar');
        } finally {
            await other.closeAllDatabases();
            await otherFake.stop();
        }
    });
});

// A FaultStorage whose copy stays in its bucket, as an s3 mount's storage does.
class BucketFaultStorage extends FaultStorage {
    public constructor(private readonly bucket: S3Storage) {
        super(bucket);
    }

    public copy(fromKey: string, toKey: string): Promise<void> {
        return this.bucket.copy(fromKey, toKey);
    }
}
