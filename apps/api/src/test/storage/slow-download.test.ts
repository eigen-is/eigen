import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { MountConfig, S3Config } from '@workspace/lib/types';
import type { DatabaseConfig } from '../../lib/core';
import { getHome } from '../../lib/home';
import { CONTENT_REINDEX_CAP_SECONDS } from '../../lib/mount/content-reindex-queue';
import type { Mount } from '../../lib/mount/mount';
import { getContentDirtyPaths } from '../../lib/mount/search-index';
import { setShutdownDrainDeadline } from '../../lib/mount/upload-limits';
import { extractText } from '../../lib/search/extract-text';
import { writeTempWithHash } from '../../lib/storage/deadline';
import { LocalStorage } from '../../lib/storage/local-storage';
import { checkS3Connection } from '../../lib/storage/s3-storage';
import { DEFAULT_RETENTION, HOUR_MS } from '../../lib/versioning/retention';
import { snapshotContainerDataDb } from '../../lib/versioning/snapshot';
import { VERSIONS_FOLDER_NAME } from '../../lib/versioning/versions-folder';
import { FakeS3Server } from '../fake-s3-server';
import {
    createGetLocalDatabase,
    createS3MountConfig,
    docSchema,
    openFaultMount,
    passStorageDeadline,
    provisionDoc,
    registerFaultMount,
    SETTLE_BOUND_MS,
    STALL_BOUND_MS,
    settleContainer,
    settlesWithin,
} from '../fault-storage-helpers';
import { whileDiskFull } from '../full-disk-test-helpers';
import { seedFile, TEST_ACTOR } from '../mount-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { getTestContext } from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { eventually } from '../wait-test-helpers';

// A mount whose real S3Storage talks to a FakeS3Server that stalls, fails or cuts its reads.

const TEST_DIR = join(TEST_DATA_DIR, 'slow-download');
const OWNER_ID = 'test-owner-id';

const docConfig: DatabaseConfig<typeof docSchema> = {
    name: 'slow-download-doc',
    currentVersion: 1,
    schema: docSchema,
    synchronous: 'NORMAL',
    migrations: [{ version: 1, up: (db) => db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, data TEXT)') }],
};

// A closed, fully acked container whose data.db holds `rows` rows, so the next open has to GET it.
async function storedDoc(mount: Mount, rows = 1): Promise<{ containerId: string; dataDbId: string; dataKey: string }> {
    const doc = await provisionDoc(mount);
    const managed = await mount.createDatabase(docConfig, doc.dataDbId);
    for (let id = 1; id <= rows; id++)
        managed.db
            .insert(docSchema.items)
            .values({ id, data: 'x'.repeat(512) })
            .run();
    await settleContainer(mount, doc.containerId);
    return { ...doc, dataKey: await mount.getStorageKey(doc.dataDbId) };
}

// A plain file already in the bucket, big enough that a stall-body GET holds after its first half.
async function storedFile(name: string): Promise<{ fileId: string; key: string }> {
    const rootId = (await mount.getRootFolder()).id;
    const bytes = new Uint8Array(256 * 1024).fill(7);
    const fileId = await seedFile(mount, rootId, name, 'application/octet-stream', bytes.length, bytes);
    return { fileId, key: await mount.getStorageKey(fileId) };
}

let fake: FakeS3Server;
let s3Config: S3Config;
let mountConfig: MountConfig;
let mount: Mount;

beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
beforeEach(async () => {
    const id = `slow-${Math.random().toString(36).slice(2)}`;
    fake = new FakeS3Server(new LocalStorage(join(TEST_DIR, `bucket-${id}`)));
    s3Config = await fake.start();
    mountConfig = { ...createS3MountConfig(id), s3Config };
    mount = await openFaultMount(OWNER_ID, TEST_DIR, mountConfig, createGetLocalDatabase(TEST_DIR));
    await mount.init();
});
afterEach(async () => {
    fake.heal();
    await mount.closeAllDatabases();
    await fake.stop();
});
afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

describe('Stalled S3 reads', () => {
    test('a download whose HEAD stalls answers 503 instead of waiting on the backend', async () => {
        const rootId = (await mount.getRootFolder()).id;
        const fileId = await seedFile(mount, rootId, 'a.bin', 'application/octet-stream', 4, new Uint8Array(4));
        fake.faults.set(await mount.getStorageKey(fileId), 'stall');
        const { started: failure } = await passStorageDeadline(
            () => mount.readFile(fileId).catch((error: unknown) => error),
            () => fake.heldCount > 0,
        );
        expect(await settlesWithin([failure], STALL_BOUND_MS)).toBe(true);
        expect(await failure).toMatchObject({ status: 503 });
    });

    test('a document open whose data.db GET stalls mid-body answers 503', async () => {
        const { dataDbId, dataKey } = await storedDoc(mount);
        fake.faults.set(dataKey, 'stall-body');
        const { started: failure } = await passStorageDeadline(
            () => mount.withDatabase(docConfig, dataDbId, async () => {}).catch((error: unknown) => error),
            () => fake.heldCount > 0,
        );
        expect(await settlesWithin([failure], STALL_BOUND_MS)).toBe(true);
        expect(await failure).toMatchObject({ status: 503 });
    });

    // The snapshot holds the lock across its GET, so the storage deadline is what bounds the wait.
    test('the container lock frees while a version snapshot waits on its S3 GET', async () => {
        const { containerId, dataKey } = await storedDoc(mount);
        fake.faults.set(dataKey, 'stall-body');
        const { started: snapshot } = await passStorageDeadline(
            () => snapshotContainerDataDb(mount, containerId, DEFAULT_RETENTION).catch(() => {}),
            () => fake.heldCount > 0,
        );
        const next = mount.withPathLock(containerId, async () => 'free');
        try {
            expect(await settlesWithin([next], STALL_BOUND_MS)).toBe(true);
        } finally {
            fake.heal();
            await snapshot;
            await next;
        }
    });

    test('a data.db GET in progress leaves the live working copy unwritten', async () => {
        const { dataDbId, dataKey } = await storedDoc(mount, 64);
        const before = new Set(readdirSync(mount.tmpDir));
        fake.faults.set(dataKey, 'stall-body');
        const open = mount.withDatabase(docConfig, dataDbId, async () => {});
        try {
            // The first half of the body is on disk, wherever the download writes it.
            await eventually(
                () =>
                    readdirSync(mount.tmpDir).some(
                        (name) => !before.has(name) && Bun.file(join(mount.tmpDir, name)).size > 0,
                    ),
                'the first half of the body on disk',
            );
            expect(existsSync(mount.getTempPath(dataDbId))).toBe(false);
        } finally {
            fake.heal();
            await open;
        }
    });
});

describe('Whole-body reads', () => {
    test('a whole-body read whose GET stalls mid-body answers 503', async () => {
        const { fileId, key } = await storedFile('e.bin');
        fake.faults.set(key, 'stall-body');
        const { started: failure } = await passStorageDeadline(
            () => mount.readBytes(fileId).catch((error: unknown) => error),
            () => fake.heldCount > 0,
        );
        expect(await settlesWithin([failure], STALL_BOUND_MS)).toBe(true);
        expect(await failure).toMatchObject({ status: 503 });
    });

    test('a whole-body read whose GET fails answers 503, not the raw S3 error', async () => {
        const { fileId, key } = await storedFile('f.bin');
        fake.faults.set(key, 'fail-get');
        expect(await rejectionOf(mount.readBytes(fileId))).toMatchObject({ status: 503 });
    });

    test('a full disk surfaces its own error, not a 503', async () => {
        const { key } = await storedFile('g.bin');
        const tempPath = mount.getTempPath(crypto.randomUUID());
        const failing = whileDiskFull(1024, () => writeTempWithHash(tempPath, mount.storage.read(key)));
        expect(await rejectionOf(failing)).toMatchObject({ code: 'EFBIG' });
    });

    test('mount teardown does not wait on a text extraction whose GET stalls', async () => {
        const rootId = (await mount.getRootFolder()).id;
        const fileId = await seedFile(mount, rootId, 'notes.txt', 'text/plain', 5, new TextEncoder().encode('notes'));
        fake.faults.set(await mount.getStorageKey(fileId), 'stall-body');
        // The same mount restarted with an extractor: its reindex queue replays the dirty row at init.
        await mount.closeAllDatabases();
        mount = await openFaultMount(OWNER_ID, TEST_DIR, mountConfig, createGetLocalDatabase(TEST_DIR), {
            extractContent: extractText,
        });
        await mount.init();
        await eventually(() => fake.heldCount > 0, 'the GET to hang');
        expect(await settlesWithin([mount.closeAllDatabases()], SETTLE_BOUND_MS)).toBe(true);
    });

    test('the teardown abort stops the reindex drain and leaves its backlog due', async () => {
        const rootId = (await mount.getRootFolder()).id;
        for (let i = 0; i < 20; i++) {
            const fileId = await seedFile(
                mount,
                rootId,
                `n${i}.txt`,
                'text/plain',
                5,
                new TextEncoder().encode('notes'),
            );
            fake.faults.set(await mount.getStorageKey(fileId), 'stall-body');
        }
        await mount.closeAllDatabases();
        mount = await openFaultMount(OWNER_ID, TEST_DIR, mountConfig, createGetLocalDatabase(TEST_DIR), {
            extractContent: extractText,
        });
        await mount.init();
        await eventually(() => fake.heldCount > 0, 'the GET to hang');
        mount.downloads.abort();
        await mount.reindexQueue?.drain();
        expect(getContentDirtyPaths(mount, CONTENT_REINDEX_CAP_SECONDS, 100)).toHaveLength(20);
    });
});

test('a connection check the storage never answers fails and says so', async () => {
    fake.faults.set('.eigen-connection-test', 'stall');
    const { started: check } = await passStorageDeadline(
        () => checkS3Connection(s3Config),
        () => fake.heldCount > 0,
    );
    expect(await settlesWithin([check], STALL_BOUND_MS)).toBe(true);
    expect(await check).toEqual({ ok: false, message: 'The storage did not answer in time' });
});

describe('A stalled DELETE', () => {
    test('a shutdown close does not wait on pruning a version whose DELETE stalls', async () => {
        const policy = { keepAllMs: 0, buckets: [{ intervalMs: HOUR_MS, count: 1 }] };
        const { containerId, dataDbId } = await storedDoc(mount);
        // Two versions of one hour, so the close-time snapshot's prune has the older one to delete. They are hours old,
        // since a close makes no version within ten minutes of the last.
        const earlier = Math.floor(Date.now() / HOUR_MS - 2) * HOUR_MS;
        try {
            for (const at of [earlier, earlier + 1]) {
                setSystemTime(new Date(at));
                await snapshotContainerDataDb(mount, containerId, policy);
            }
        } finally {
            setSystemTime();
        }
        await mount.uploadQueue?.drain({ flushNow: true });
        const versions = await mount.getChildByName(containerId, VERSIONS_FOLDER_NAME);
        const stored = await mount.listFolder(versions?.id ?? '');
        expect(stored).toHaveLength(2);
        for (const version of stored) {
            fake.faults.set(await mount.getStorageKey(version.id), 'stall');
        }
        await mount.withDatabase(
            { ...docConfig, snapshot: { policy, writesPerSnapshot: 1_000 } },
            dataDbId,
            async (managed) => {
                managed.db.insert(docSchema.items).values({ id: 2, data: 'y' }).run();
            },
        );
        setShutdownDrainDeadline(Date.now() + SETTLE_BOUND_MS);
        try {
            expect(await settlesWithin([mount.closeAllDatabases()], SETTLE_BOUND_MS)).toBe(true);
        } finally {
            setShutdownDrainDeadline(null);
        }
    });
});

describe('S3 reads that fail', () => {
    test('a download whose HEAD fails answers 503', async () => {
        const rootId = (await mount.getRootFolder()).id;
        const fileId = await seedFile(mount, rootId, 'b.bin', 'application/octet-stream', 4, new Uint8Array(4));
        fake.faults.set(await mount.getStorageKey(fileId), 'fail');
        expect(await rejectionOf(mount.readFile(fileId))).toMatchObject({ status: 503 });
    });

    // The bucket cannot copy here, so the copy reads the object.
    test('a copy whose source GET dies midway leaves nothing in tmp/', async () => {
        const rootId = (await mount.getRootFolder()).id;
        const bytes = new Uint8Array(256 * 1024).fill(7);
        const fileId = await seedFile(mount, rootId, 'c.bin', 'application/octet-stream', bytes.length, bytes);
        const inBucket = spyOn(mount, 'createFileCopy').mockResolvedValue(null);
        const before = readdirSync(mount.tmpDir);
        fake.faults.set(await mount.getStorageKey(fileId), 'cut');
        const copied = mount.copyPath(
            mount,
            await mount.listCopy(await mount.getActivePath(fileId)),
            rootId,
            'c copy.bin',
            (pathId) => mount.deletePath(pathId),
            TEST_ACTOR,
        );
        expect(await rejectionOf(copied)).toMatchObject({ status: 503 });
        inBucket.mockRestore();
        expect(readdirSync(mount.tmpDir)).toEqual(before);
    });
});

describe('Abandoned downloads', () => {
    test('a client that abandons a streaming download closes the upstream GET', async () => {
        const rootId = (await mount.getRootFolder()).id;
        const bytes = new Uint8Array(256 * 1024).fill(7);
        const fileId = await seedFile(mount, rootId, 'd.bin', 'application/octet-stream', bytes.length, bytes);
        fake.faults.set(await mount.getStorageKey(fileId), 'stall-body');
        const reader = (await mount.readFile(fileId))?.stream().getReader();
        expect((await reader?.read())?.done).toBe(false);
        await reader?.cancel();
        await eventually(() => fake.abandoned === 1, 'the GET to close');
    });
});

describe('A stalled GET and the Home', () => {
    test("the owner's next request gets a Home while the idle one waits on a stalled document GET", async () => {
        const ctx = await getTestContext();
        const ownerId = ctx.alice.user.id;
        const home = await getHome(ownerId);
        const homeMount = await openFaultMount(
            ownerId,
            home.homeDir,
            { ...createS3MountConfig('slow-home'), s3Config },
            home.getLocalDatabase.bind(home),
        );
        await homeMount.init();
        registerFaultMount(home.drive, homeMount);
        const rootId = (await homeMount.getRootFolder()).id;
        const doc = await home.drive.create(homeMount.id, rootId, 'Stalled', 'doc', home.user);
        await settleContainer(homeMount, doc.id);
        const dataDbId = (await homeMount.getChildByName(doc.id, 'data.db'))?.id ?? '';

        fake.faults.set(await homeMount.getStorageKey(dataDbId), 'stall-body');
        const open = home.drive.getCollabDocument(homeMount.id, doc.id);
        open.catch(() => {});
        await eventually(() => fake.heldCount > 0, 'the GET to hang');
        const shutdown = home.close();
        const next = getHome(ownerId);
        next.catch(() => {});
        try {
            // A whole Home tears down and inits here, so the bound is looser than one storage call's; the wedge outlasts it.
            expect(await settlesWithin([next], 20 * STALL_BOUND_MS)).toBe(true);
            expect(await next).not.toBe(home);
        } finally {
            fake.heal();
            await shutdown;
            await open.catch(() => {});
            await next;
        }
    });
});
