import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { DatabaseConfig } from '../../lib/core';
import { eventLoopTurn } from '../../lib/core';
import { buildUploadDestinationKey } from '../../lib/mount/helpers';
import type { Mount } from '../../lib/mount/mount';
import { buildStorageKey } from '../../lib/mount/names';
import { getUploadSemaphore, setShutdownDrainDeadline } from '../../lib/mount/upload-limits';
import { DEFAULT_RETENTION } from '../../lib/versioning/retention';
import { replaceContainerDataDb, snapshotContainerDataDb } from '../../lib/versioning/snapshot';
import { VERSIONS_FOLDER_NAME } from '../../lib/versioning/versions-folder';
import type { FaultStorage } from '../fault-storage-helpers';
import {
    countBackingRows,
    createFaultMount,
    docSchema,
    holdUploadRetries,
    passPutDeadline,
    pendingUploadCount,
    provisionDoc,
    readItems,
    SETTLE_BOUND_MS,
    settlesWithin,
} from '../fault-storage-helpers';
import { whileDiskFull } from '../full-disk-test-helpers';
import { overwriteFile, seedFile, withFailingWrite } from '../mount-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { testUnlessRoot, whileUnreadable } from '../unreadable-test-helpers';
import { eventually, present } from '../wait-test-helpers';

// Failure-injection pass over the write-behind upload queue (docs/SYNC.md, upload-queue.ts):
// process death mid-drain, corrupted staged bytes, and the orphaned-PUT class — a PUT that
// stalls past the client-side timeout, is treated as failed, and then COMPLETES server-side
// after a newer PUT for the same key already landed. Pins the orphan-tracking repair
// (trackOrphan) and the staged-copy integrity check. Sibling of sync-resilience.test.ts.

const TEST_DIR = join(TEST_DATA_DIR, 'uq-failure-injection');
const OWNER_ID = 'test-owner-id';

// No snapshot config — a close-time version enqueue would just be noise here.
const docConfig: DatabaseConfig<typeof docSchema> = {
    name: 'uq-chaos-doc',
    currentVersion: 1,
    schema: docSchema,
    synchronous: 'NORMAL',
    migrations: [{ version: 1, up: (db) => db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, data TEXT)') }],
};

const createdMounts: Mount[] = [];

async function createS3Mount(id: string): Promise<{ mount: Mount; fault: FaultStorage }> {
    const { mount, fault } = await createFaultMount(OWNER_ID, TEST_DIR, id);
    createdMounts.push(mount);
    return { mount, fault };
}

beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
afterEach(async () => {
    setShutdownDrainDeadline(null);
    for (const mount of createdMounts) {
        try {
            await mount.closeAllDatabases();
        } catch {}
    }
    createdMounts.length = 0;
});
afterAll(() => {
    try {
        rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
});

describe('process death mid-drain', () => {
    test('death while a PUT is in flight: replay converges; the late orphan of the same bytes is harmless', async () => {
        const m1 = await createS3Mount('death-mid-put');
        await m1.mount.init();
        const { dataDbId } = await provisionDoc(m1.mount);

        // Ack the create-time schema PUT first (createDatabase flushes the new schema), so
        // the one parked write below is exactly the {1,2} upload under test.
        const managed = await m1.mount.createDatabase(docConfig, dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m1.mount)).toBe(0);

        // Enqueue {1,2} and let the drain enter the PUT, then park it there — the process "dies"
        // with the row + staged copy on disk, inFlight non-empty, and the PUT unacked.
        m1.fault.parkWrites = true;
        managed.db
            .insert(docSchema.items)
            .values([
                { id: 1, data: 'a' },
                { id: 2, data: 'b' },
            ])
            .run();
        await m1.mount.closeDatabase(dataDbId); // enqueues; the kicked drain parks in storage.write
        await eventually(() => m1.fault.parkedCount === 1, 'the PUT to park');
        expect(pendingUploadCount(m1.mount)).toBe(1);

        // "Restart": a fresh mount over the same metadata.db/staging/backing store. reconcile must
        // re-enqueue the persisted row and the replay must land the staged bytes.
        const m2 = await createS3Mount('death-mid-put');
        await m2.mount.init();
        await m2.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m2.mount)).toBe(0);
        expect(await countBackingRows(m2.mount, dataDbId, TEST_DIR)).toBe(2);
        expect(readdirSync(m2.mount.stagingDir)).toHaveLength(0);

        // The dead process's PUT now lands late. Same key, same staged bytes as the replay —
        // idempotent by design (invariant 6), so the object must not change. Close m1's queue
        // first: a dead process never runs its post-PUT bookkeeping, and letting the live m1
        // resume would misread m2's ack (row gone) as a cancel and delete the object.
        void m1.mount.uploadQueue?.close();
        await m1.fault.releaseOldestParked();
        expect(await countBackingRows(m2.mount, dataDbId, TEST_DIR)).toBe(2);
    });

    test('death after the PUT landed but before the ack bookkeeping: replay re-PUTs, converges, cleans up', async () => {
        const m1 = await createS3Mount('death-pre-ack');
        m1.fault.failNextWrites = 9999; // keep the queue from draining on its own
        await m1.mount.init();
        const { dataDbId } = await provisionDoc(m1.mount);
        const managed = await m1.mount.createDatabase(docConfig, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await m1.mount.closeDatabase(dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m1.mount)).toBe(1);

        // Land the staged bytes by hand — the PUT acked, then the process died before the row
        // delete + staging unlink.
        const key = buildStorageKey(dataDbId, 'data.db');
        const staged = readdirSync(m1.mount.stagingDir);
        expect(staged).toHaveLength(1);
        m1.fault.failNextWrites = 0;
        await m1.fault.write(key, Bun.file(join(m1.mount.stagingDir, staged[0])));
        expect(await countBackingRows(m1.mount, dataDbId, TEST_DIR)).toBe(1);

        // The process dies: stop m1's queue, or its armed backoff retry (a random 0-2s) fires into
        // the replay below, acks first, and m2 misreads the vanished row as a cancel.
        void m1.mount.uploadQueue?.close();

        // Restart: the leftover row replays; the duplicate PUT is idempotent and the row clears.
        const m2 = await createS3Mount('death-pre-ack');
        await m2.mount.init();
        await m2.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m2.mount)).toBe(0);
        expect(await countBackingRows(m2.mount, dataDbId, TEST_DIR)).toBe(1);
        expect(readdirSync(m2.mount.stagingDir)).toHaveLength(0);
    });
});

describe('a Home that closes and reopens in one process', () => {
    // An idle close or an eviction closes the mount's queue while a PUT is on the wire, and the next
    // request reopens the Home at once. The old PUT must not land over what the new queue acked.
    test('a PUT of the closed queue cannot land over newer bytes the reopened mount acked', async () => {
        const m1 = await createS3Mount('reopen-old-put');
        await m1.mount.init();
        const { dataDbId } = await provisionDoc(m1.mount);
        const managed = await m1.mount.createDatabase(docConfig, dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });

        // {1} stages on the close and its PUT parks on the wire.
        m1.fault.parkWrites = true;
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await m1.mount.closeDatabase(dataDbId);
        const oldPut = await m1.fault.waitForParked(() => true);

        // The Home reopens as soon as the old one has closed, and writes {1,2}, which acks.
        const m2 = await createS3Mount('reopen-old-put');
        const reopened = m1.mount.closeAllDatabases().then(async () => {
            await m2.mount.init();
            await m2.mount.withDatabase(docConfig, dataDbId, async (db) => {
                db.db.insert(docSchema.items).values({ id: 2, data: 'b' }).run();
            });
            await m2.mount.closeDatabase(dataDbId);
            await m2.mount.uploadQueue?.drain({ flushNow: true });
        });
        // The close waits for the PUT on the wire, so the reopen cannot finish while the PUT is held. The bound is
        // long enough for it to finish if the close did not wait.
        expect(await settlesWithin([reopened], SETTLE_BOUND_MS)).toBe(false);

        await oldPut.land();
        await reopened;
        expect(await countBackingRows(m2.mount, dataDbId, TEST_DIR)).toBe(2);
    });

    // A timed-out PUT that lands while the queue closes rolls the object back to its older bytes.
    // The queue still has its metadata.db then, so it stages the acked bytes again for the reopen.
    test('an orphan that lands while the queue closes is repaired by the reopened mount', async () => {
        const m1 = await createS3Mount('reopen-orphan');
        await m1.mount.init();
        const { dataDbId } = await provisionDoc(m1.mount);
        const managed = await m1.mount.createDatabase(docConfig, dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });

        // {1} parks and times out into an orphan, then {1,2} acks over it.
        m1.fault.parkWrites = true;
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await passPutDeadline(
            () => managed.flush(),
            () => m1.fault.parkedCount === 1,
        );
        const orphan = await m1.fault.waitForParked(() => true);
        await m1.mount.uploadQueue?.drain();
        m1.fault.parkWrites = false;
        managed.db.insert(docSchema.items).values({ id: 2, data: 'b' }).run();
        await m1.mount.closeDatabase(dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(m1.mount, dataDbId, TEST_DIR)).toBe(2);

        const m2 = await createS3Mount('reopen-orphan');
        const reopened = m1.mount.closeAllDatabases().then(async () => {
            await m2.mount.init();
            await m2.mount.uploadQueue?.drain({ flushNow: true });
        });
        // The close waits for the orphan, so metadata.db is still open when it lands and the repair can stage.
        expect(await settlesWithin([reopened], SETTLE_BOUND_MS)).toBe(false);

        await orphan.land();
        await reopened;
        expect(await countBackingRows(m2.mount, dataDbId, TEST_DIR)).toBe(2);
    });
});

describe('corrupted staged copy', () => {
    test('a truncated staged file is dropped, not uploaded: the object stays last-good', async () => {
        const m1 = await createS3Mount('staging-truncated');
        await m1.mount.init();
        const { dataDbId } = await provisionDoc(m1.mount);

        // Baseline {1} fully acked → "S3" holds a good object.
        const managed = await m1.mount.createDatabase(docConfig, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await managed.flush();
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(m1.mount, dataDbId, TEST_DIR)).toBe(1);

        // Outage: a new write {1,2} stages + queues but never acks.
        m1.fault.failNextWrites = 9999;
        managed.db.insert(docSchema.items).values({ id: 2, data: 'b' }).run();
        await m1.mount.closeDatabase(dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m1.mount)).toBe(1);

        // Disk damage in the replay window truncates the staged copy to 0 bytes; the durable row
        // survives (the pairing needs the row's WAL commit flushed but not the staging bytes —
        // narrow, but it is the on-disk state a power cut can leave).
        const staged = readdirSync(m1.mount.stagingDir);
        expect(staged).toHaveLength(1);
        await Bun.write(join(m1.mount.stagingDir, staged[0]), new Uint8Array(0));

        // The process dies (its armed retry must not race the replay), then restarts with a healthy
        // backend: reconcile keeps the row (file exists), but the drain refuses to PUT a copy that
        // fails the SQLite magic check (isSqliteFile) — the poison row and staged copy are dropped
        // loudly instead of acking 0 bytes over the good object.
        void m1.mount.uploadQueue?.close();
        const m2 = await createS3Mount('staging-truncated');
        await m2.mount.init();
        await m2.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m2.mount)).toBe(0);
        expect(readdirSync(m2.mount.stagingDir)).toHaveLength(0);

        // The object is left stale-good: the {2} tail edit is lost with its corrupt staged copy,
        // but the good {1} object survives and the doc reopens cleanly.
        expect(await countBackingRows(m2.mount, dataDbId, TEST_DIR)).toBe(1);
        expect(await readItems(m2.mount, docConfig, dataDbId)).toHaveLength(1);
    });
});

// On a full disk every retry would leave one more copy, and none of them ever goes, so the disk stays full.
describe('a staged copy that never gets its row', () => {
    // A document with a write its bucket has not seen, and nothing staged.
    async function dirtyDocument(id: string) {
        const { mount } = await createS3Mount(id);
        await mount.init();
        const { containerId, dataDbId } = await provisionDoc(mount);
        const managed = await mount.createDatabase(docConfig, dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        expect(readdirSync(mount.stagingDir)).toEqual([]);
        return { mount, containerId, managed };
    }

    test('goes when an overwrite of a file still waiting for its upload fails', async () => {
        const { mount } = await createS3Mount('unqueued-overwrite');
        await mount.init();
        const queue = present(mount.uploadQueue, 'the upload queue');
        const rootId = (await mount.getRootFolder()).id;
        const fileId = await seedFile(mount, rootId, 'a.txt', 'text/plain', 6, Buffer.from('stored'));
        const waiting = queue.newStagingPath();
        writeFileSync(waiting, 'waiting');
        await queue.close(0);
        queue.enqueueStaged(await mount.getStorageKey(fileId), waiting, false);

        await withFailingWrite(mount, 'INSERT ON pending_uploads', async () => {
            await rejectionOf(overwriteFile(mount, fileId, Buffer.from('newer')));
        });
        expect(readdirSync(mount.stagingDir)).toEqual([basename(waiting)]);
    });

    test('goes when the sync of a document fails', async () => {
        const { mount, managed } = await dirtyDocument('unqueued-sync');
        await withFailingWrite(mount, 'INSERT ON pending_uploads', async () => {
            await rejectionOf(managed.flush());
        });
        expect(readdirSync(mount.stagingDir)).toEqual([]);

        // SQLite leaves the file it could not fill.
        await rejectionOf(whileDiskFull(1000, () => managed.flush()));
        expect(readdirSync(mount.stagingDir)).toEqual([]);
    });

    test('goes when the restore of a chat version fails', async () => {
        const { mount, containerId, managed } = await dirtyDocument('unqueued-restore');
        const version = join(TEST_DIR, `${crypto.randomUUID()}.db`);
        managed.stageCopy(version);
        await managed.flush();
        await mount.uploadQueue?.drain({ flushNow: true });

        await withFailingWrite(mount, 'INSERT ON pending_uploads', async () => {
            await rejectionOf(replaceContainerDataDb(mount, containerId, version));
        });
        expect(readdirSync(mount.stagingDir)).toEqual([]);
    });

    test.each(['paths', 'pending_uploads'])('goes when a version gets no row in %s', async (table) => {
        const { mount, containerId } = await dirtyDocument(`unqueued-version-${table}`);
        // The first version makes the versions folder.
        await snapshotContainerDataDb(mount, containerId, DEFAULT_RETENTION);
        await mount.uploadQueue?.drain({ flushNow: true });
        const versionsId = present(await mount.getChildByName(containerId, VERSIONS_FOLDER_NAME), 'the folder').id;
        const versions = await mount.listFolder(versionsId);

        await withFailingWrite(mount, `INSERT ON ${table}`, async () => {
            await rejectionOf(snapshotContainerDataDb(mount, containerId, DEFAULT_RETENTION));
        });
        expect(readdirSync(mount.stagingDir)).toEqual([]);
        expect(pendingUploadCount(mount)).toBe(0);
        // A version with no bytes could count as the newest of its hour, and a prune a day later delete the good one.
        expect(await mount.listFolder(versionsId)).toEqual(versions);
    });
});

describe('a drain that ends without an upload', () => {
    const stage = (mount: Mount, key: string) =>
        present(mount.uploadQueue, 'the upload queue').stage(key, false, (staging) => writeFileSync(staging, key));

    // A full disk fails these writes, and nothing else may ever call the queue again.
    test.each([
        ['ack', 'DELETE', 0],
        ['backoff', 'UPDATE', 1],
    ])('a failed write of the %s is tried again by the queue itself', async (what, write, failedPuts) => {
        const { mount, fault } = await createS3Mount(`unwritten-${what}`);
        await mount.init();
        holdUploadRetries(5);
        fault.failNextWrites = failedPuts;
        await withFailingWrite(mount, `${write} ON pending_uploads`, async () => {
            stage(mount, 'a.txt');
            await rejectionOf(present(mount.uploadQueue, 'the upload queue').drain());
        });

        await eventually(() => pendingUploadCount(mount) === 0, 'the upload to be tried again');
        expect(await fault.read('a.txt').text()).toBe('a.txt');
    });

    test('an upload queued as a drain with nothing to do ends still goes', async () => {
        const { mount, fault } = await createS3Mount('queued-at-drain-end');
        await mount.init();
        void mount.uploadQueue?.drain();
        stage(mount, 'a.txt');

        await eventually(() => pendingUploadCount(mount) === 0, 'the upload');
        expect(await fault.read('a.txt').text()).toBe('a.txt');
    });
});

describe('unreadable staged copy', () => {
    // The copy may be the only one of its bytes, so it waits for the disk while the other uploads go on.
    testUnlessRoot.each(['folder', 'file'] as const)(
        'a pending upload behind a locked %s keeps its row and copy, and lands once it can be read',
        async (locked) => {
            const id = `staging-locked-${locked}`;
            const m1 = await createS3Mount(id);
            await m1.mount.init();
            const queue = present(m1.mount.uploadQueue, 'the upload queue');
            m1.fault.failNextWrites = 9999;
            const staged = queue.newStagingPath();
            const db = new Database(staged, { create: true });
            db.run('CREATE TABLE items (id INTEGER PRIMARY KEY)');
            db.close();
            const bytes = readFileSync(staged);
            queue.enqueueStaged('locked.db', staged, true);
            const healthy = queue.newStagingPath();
            writeFileSync(healthy, 'healthy');
            queue.enqueueStaged('healthy.txt', healthy, false);
            await queue.drain();
            expect(pendingUploadCount(m1.mount)).toBe(2);
            void queue.close();

            const { mount, fault } = await createS3Mount(id);
            await whileUnreadable(staged, locked, async () => {
                await mount.init();
                await mount.uploadQueue?.drain({ flushNow: true });

                expect(await fault.read('healthy.txt').text()).toBe('healthy');
                expect(await fault.exists('locked.db')).toBe(false);
                expect(mount.uploadQueue?.getPendingStagingPath('locked.db')).toBe(staged);
                expect(readdirSync(mount.stagingDir)).toEqual([basename(staged)]);
            });

            await mount.uploadQueue?.drain({ flushNow: true });
            expect(Buffer.from(await fault.read('locked.db').arrayBuffer())).toEqual(bytes);
            expect(pendingUploadCount(mount)).toBe(0);
        },
    );
});

describe('orphaned PUT past the client-side timeout (performUpload / trackOrphan)', () => {
    // A PUT stalls past its timeout and counts as failed, and the newer bytes land and ack through a later one. When
    // the orphan then completes it rolls the object back, so the acked bytes are kept until it settles and re-uploaded.
    test('an orphan landing after a newer acked PUT is repaired: the acked bytes are re-uploaded', async () => {
        const m1 = await createS3Mount('orphan-regression');
        await m1.mount.init();
        const { dataDbId } = await provisionDoc(m1.mount);

        // Ack the create-time schema PUT so the one orphan below is exactly the {1} upload.
        const managed = await m1.mount.createDatabase(docConfig, dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m1.mount)).toBe(0);

        // Sync {1}: its PUT parks (stalled) and the ceiling fails the attempt into backoff.
        m1.fault.parkWrites = true;
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await passPutDeadline(
            () => managed.flush(), // stages {1}, kicks the drain, parks in storage.write
            () => m1.fault.parkedCount === 1,
        );
        await m1.mount.uploadQueue?.drain(); // returns once the timeout fired and the row backed off
        expect(pendingUploadCount(m1.mount)).toBe(1);

        // The user keeps typing and closes the doc: {1,2} stages, supersedes the row, and — with
        // the backend healthy again — PUTs and acks. Queue empty, staging empty, temp cleaned.
        m1.fault.parkWrites = false;
        managed.db.insert(docSchema.items).values({ id: 2, data: 'b' }).run();
        await m1.mount.closeDatabase(dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m1.mount)).toBe(0);
        expect(readdirSync(m1.mount.stagingDir)).toHaveLength(0);
        expect(existsSync(m1.mount.getTempPath(dataDbId))).toBe(false);
        expect(await countBackingRows(m1.mount, dataDbId, TEST_DIR)).toBe(2); // newest bytes are live

        // The orphaned {1} PUT now completes server-side, after the newer object landed. Its
        // settlement re-enqueues the retained {1,2} bytes; wait for that repair to land and ack
        // before simulating the restart (in a real restart the old process is gone).
        await m1.fault.releaseOldestParked();
        await eventually(
            async () =>
                (await countBackingRows(m1.mount, dataDbId, TEST_DIR)) === 2 && pendingUploadCount(m1.mount) === 0,
            'the repair to land and ack',
        );

        // A later restart+reopen converges on the newest synced bytes {1,2}.
        const m2 = await createS3Mount('orphan-regression');
        await m2.mount.init();
        await m2.mount.uploadQueue?.drain({ flushNow: true });
        expect(await readItems(m2.mount, docConfig, dataDbId)).toHaveLength(2);
    });

    // The repair stages the kept bytes only when no newer copy waits: a pending row holds newer bytes, and it lands
    // after the orphan anyway.
    test('an orphan that settles while newer bytes are pending leaves those bytes to land last', async () => {
        const m1 = await createS3Mount('orphan-under-pending');
        await m1.mount.init();
        const { dataDbId } = await provisionDoc(m1.mount);
        const managed = await m1.mount.createDatabase(docConfig, dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });

        // {1} parks past the ceiling: an orphan.
        m1.fault.parkWrites = true;
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await passPutDeadline(
            () => managed.flush(),
            () => m1.fault.parkedCount === 1,
        );
        await m1.mount.uploadQueue?.drain();

        // {1,2} acks over it, so the queue keeps those bytes for the repair.
        m1.fault.parkWrites = false;
        managed.db.insert(docSchema.items).values({ id: 2, data: 'b' }).run();
        await managed.flush();
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m1.mount)).toBe(0);

        // {1,2,3} stages and its PUT fails, so it waits as a pending row.
        m1.fault.failNextWrites = 1;
        managed.db.insert(docSchema.items).values({ id: 3, data: 'c' }).run();
        await managed.flush();
        await m1.mount.uploadQueue?.drain();
        expect(pendingUploadCount(m1.mount)).toBe(1);

        await m1.fault.releaseOldestParked();
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(m1.mount, dataDbId, TEST_DIR)).toBe(3);
    });

    // A restore stages plain files too (lib/backup/restore.ts), and the repair above re-stages the
    // bytes it retained. If that re-stage forgot what kind of copy they were, the SQLite header check
    // would drop a perfectly good PNG or text file and the object would stay at the orphan's bytes.
    test('an orphaned plain file keeps its kind: the repair re-uploads it instead of dropping it', async () => {
        const { mount, fault } = await createS3Mount('orphan-plain-file');
        await mount.init();
        const queue = mount.uploadQueue;
        if (!queue) throw new Error('an s3 mount has an upload queue');
        const key = 'restored-plain-file.png';

        // v1 stages and its PUT parks past the ceiling: an orphan, still live in-process.
        fault.parkWrites = true;
        const first = queue.newStagingPath();
        writeFileSync(first, 'v1');
        await passPutDeadline(
            () => queue.enqueueStaged(key, first, false),
            () => fault.parkedCount === 1,
        );
        await queue.drain();
        expect(pendingUploadCount(mount)).toBe(1);

        // v2 supersedes it and acks while the orphan is unsettled, so its bytes are retained.
        fault.parkWrites = false;
        const second = queue.newStagingPath();
        writeFileSync(second, 'v2');
        queue.enqueueStaged(key, second, false);
        await queue.drain({ flushNow: true });
        expect(pendingUploadCount(mount)).toBe(0);

        // The orphan lands, rolling the object back to v1; its settlement re-stages the retained v2.
        await fault.releaseOldestParked();
        await eventually(async () => {
            const object = mount.storage.read(key);
            return (await object.exists()) && (await object.text()) === 'v2';
        }, 'the re-staged v2 to land');
        expect(await mount.storage.read(key).text()).toBe('v2');
    });

    // An error can stand for a PUT the bucket did apply, whose answer got lost on the way back.
    test('an orphan that fails after its bytes landed is repaired like one that succeeds', async () => {
        const { mount, fault } = await createS3Mount('orphan-lost-answer');
        await mount.init();
        const queue = present(mount.uploadQueue, 'the upload queue');
        const key = 'lost-answer.txt';
        const stage = (bytes: string) => queue.stage(key, false, (staging) => writeFileSync(staging, bytes));

        fault.parkWrites = true;
        await passPutDeadline(
            () => stage('older'),
            () => fault.parkedCount === 1,
        );
        const orphan = await fault.waitForParked(() => true);
        await queue.drain();
        fault.parkWrites = false;
        stage('newer');
        await queue.drain({ flushNow: true });
        expect(await fault.read(key).text()).toBe('newer');

        await orphan.loseAnswer();
        await eventually(async () => (await fault.read(key).text()) === 'newer', 'the acked bytes to land again');
        await eventually(() => pendingUploadCount(mount) === 0, 'the repair to ack');
    });

    // A PUT that timed out has left performUpload when the cancel lands, so its late landing would recreate the
    // deleted object: the cancel is flagged on the orphan, and the delete runs again when the orphan settles.
    test('cancel during a timed-out orphaned PUT: the late landing must not leave deleted bytes in storage', async () => {
        const { mount, fault } = await createS3Mount('orphan-cancel');
        await mount.init();
        const { containerId, dataDbId } = await provisionDoc(mount);
        const key = buildStorageKey(dataDbId, 'data.db');

        const managed = await mount.createDatabase(docConfig, dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true }); // ack the create-time schema PUT
        fault.parkWrites = true;
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        const { started: closed } = await passPutDeadline(
            () => mount.closeDatabase(dataDbId), // enqueues; drain parks in storage.write
            () => fault.parkedCount === 1,
        );
        await closed;
        await mount.uploadQueue?.drain(); // the ceiling fired; the attempt is failed into backoff

        // Permanent delete while the orphan is still pending server-side: cancels the row, unlinks
        // the staged copy, deletes the (not-yet-existing) object.
        await mount.deletePath(containerId);
        expect(pendingUploadCount(mount)).toBe(0);
        expect(await mount.findStorageKey(dataDbId)).toBeNull();

        // The orphan lands after the delete, resurrecting the object; its settlement re-issues
        // the delete (fire-and-forget), so poll — deleted bytes must not survive in the bucket.
        await fault.releaseOldestParked();
        await eventually(async () => !(await fault.exists(key)), 'the re-issued delete');
        expect(await fault.exists(key)).toBe(false);
    });

    // The other order: the cancel lands before the timeout fires, so it finds no orphan to flag. It flags the PUT, and
    // the timeout passes that flag on to the orphan, so the late landing is still deleted again.
    test('cancel during the flight, before the timeout fires: the late landing is still deleted', async () => {
        const { mount, fault } = await createS3Mount('orphan-cancel-early');
        await mount.init();
        const { containerId, dataDbId } = await provisionDoc(mount);
        const key = buildStorageKey(dataDbId, 'data.db');

        const managed = await mount.createDatabase(docConfig, dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true }); // ack the create-time schema PUT
        fault.parkWrites = true;
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        // Permanent delete while the PUT is parked and the ceiling has NOT fired yet.
        let deleted = false;
        await passPutDeadline(
            async () => {
                await mount.closeDatabase(dataDbId); // enqueues; drain parks in storage.write
                while (fault.parkedCount < 1) await eventLoopTurn();
                await mount.deletePath(containerId);
                deleted = true;
            },
            () => deleted,
        );
        expect(pendingUploadCount(mount)).toBe(0);
        await mount.uploadQueue?.drain(); // returns once the ceiling fired and the PUT was failed

        // The orphan lands after the delete; its settlement must re-issue the delete.
        await fault.releaseOldestParked();
        await eventually(async () => !(await fault.exists(key)), 'the re-issued delete');
        expect(await fault.exists(key)).toBe(false);
    });
});

describe('a staged copy that changes while its upload waits for a turn', () => {
    // Takes every place in the bucket's upload limit, so an upload queued now has its row read and then waits.
    function holdUploadTurns(mount: Mount): () => void {
        const limit = getUploadSemaphore(present(buildUploadDestinationKey(mount.config), 'the destination key'));
        const turn = Promise.withResolvers<void>();
        while (limit.waiting === 0) void limit.run(() => turn.promise);
        return turn.resolve;
    }

    test('a newer copy of the same key is the only one uploaded', async () => {
        const { mount, fault } = await createS3Mount('superseded-before-put');
        await mount.init();
        const queue = present(mount.uploadQueue, 'the upload queue');
        const release = holdUploadTurns(mount);
        for (const bytes of ['older', 'newer']) {
            const staged = queue.newStagingPath();
            writeFileSync(staged, bytes);
            queue.enqueueStaged('superseded.txt', staged, false);
            // The drain reads the older row and waits for its turn, before the newer copy replaces it.
            await eventLoopTurn();
        }
        release();
        await queue.drain();

        expect(fault.writeCount).toBe(1);
        expect(await fault.read('superseded.txt').text()).toBe('newer');
        expect(pendingUploadCount(mount)).toBe(0);
    });

    test('a copy that is gone drops its row and sends no PUT', async () => {
        const { mount, fault } = await createS3Mount('gone-before-put');
        await mount.init();
        const queue = present(mount.uploadQueue, 'the upload queue');
        const release = holdUploadTurns(mount);
        const staged = queue.newStagingPath();
        writeFileSync(staged, 'gone');
        queue.enqueueStaged('gone.txt', staged, false);
        rmSync(staged);
        release();
        await queue.drain();

        expect(fault.writeCount).toBe(0);
        expect(pendingUploadCount(mount)).toBe(0);
    });

    test('a deleted file sends no PUT, even when its copy is still there', async () => {
        const { mount, fault } = await createS3Mount('canceled-before-put');
        await mount.init();
        const queue = present(mount.uploadQueue, 'the upload queue');
        const release = holdUploadTurns(mount);
        const staged = queue.newStagingPath();
        writeFileSync(staged, 'deleted');
        queue.enqueueStaged('deleted.txt', staged, false);
        // The drain reads the row and waits for its turn.
        await eventLoopTurn();
        await queue.cancel(['deleted.txt']);
        // The removal of the copy may fail or come late, and a missing copy would stop the upload by itself.
        writeFileSync(staged, 'deleted');
        release();
        await queue.drain();

        expect(fault.writeCount).toBe(0);
        expect(pendingUploadCount(mount)).toBe(0);
    });
});

describe('supersede while a PUT is in flight (no timeout involved)', () => {
    test('a newer enqueue during an in-flight PUT converges to the newest bytes in one drain', async () => {
        const { mount, fault } = await createS3Mount('inflight-supersede');
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);

        const managed = await mount.createDatabase(docConfig, dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true }); // ack the create-time schema PUT

        // PUT {1} parks mid-flight (no timeout — default ceiling). The key is in inFlight, so the
        // superseding enqueue must leave its staged copy alone for the worker to clean up.
        fault.parkWrites = true;
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await managed.flush();
        await eventually(() => fault.parkedCount === 1, 'the PUT to park');

        // Newer bytes {1,2} supersede the row while {1} is mid-PUT.
        managed.db.insert(docSchema.items).values({ id: 2, data: 'b' }).run();
        await managed.flush();
        expect(pendingUploadCount(mount)).toBe(1); // PK upsert: one row, newest staging

        // {1} completes in-time (putOk, but superseded → not an ack); the same drain loop must
        // then pick up the {1,2} row and land it.
        fault.parkWrites = false;
        await fault.releaseOldestParked();
        await mount.uploadQueue?.drain({ flushNow: true });

        expect(pendingUploadCount(mount)).toBe(0);
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(2);
        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(readdirSync(mount.stagingDir)).toHaveLength(0); // both staged copies cleaned up
    });
});
