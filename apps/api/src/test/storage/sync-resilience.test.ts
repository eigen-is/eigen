import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, jest, spyOn, test } from 'bun:test';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    unlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseConfig } from '../../lib/core';
import { ApiError, eventLoopTurn, ManagedDatabase } from '../../lib/core';
import type { ContentExtractor } from '../../lib/mount/content-reindex-queue';
import { Mount } from '../../lib/mount/mount';
import { buildStorageKey } from '../../lib/mount/names';
import * as tempFiles from '../../lib/mount/temp-files';
import { getUploadSemaphore, setShutdownDrainDeadline } from '../../lib/mount/upload-limits';
import { LocalStorage } from '../../lib/storage/local-storage';
import { DEFAULT_RETENTION } from '../../lib/versioning/retention';
import { snapshotContainerDataDb } from '../../lib/versioning/snapshot';
import {
    countBackingRows,
    countRowsInFile,
    createFaultMount,
    createGetLocalDatabase,
    createS3MountConfig,
    docSchema,
    FaultStorage,
    openFaultMount,
    passPutDeadline,
    pendingUploadCount,
    provisionDoc,
    readItems,
    SETTLE_BOUND_MS,
    STALL_BOUND_MS,
    settlesWithin,
} from '../fault-storage-helpers';
import { createTestMountConfig, seedFile, TEST_ACTOR } from '../mount-test-helpers';
import { rejectionOf, statusOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { whileUnreadable } from '../unreadable-test-helpers';
import { present } from '../wait-test-helpers';

const TEST_DIR = join(TEST_DATA_DIR, 'sync-resilience');
const OWNER_ID = 'test-owner-id';

const docConfig: DatabaseConfig<typeof docSchema> = {
    name: 'sync-test-doc',
    currentVersion: 1,
    schema: docSchema,
    synchronous: 'NORMAL',
    migrations: [{ version: 1, up: (db) => db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, data TEXT)') }],
    snapshot: { policy: DEFAULT_RETENTION, writesPerSnapshot: 1_000_000 }, // snapshot only when asked
};

// Same schema, no snapshot config — for tests where a close-time version enqueue would just be
// noise (mirrors comments.db, which has no snapshot).
const docConfigNoSnap: DatabaseConfig<typeof docSchema> = {
    name: 'sync-test-doc-nosnap',
    currentVersion: 1,
    schema: docSchema,
    synchronous: 'NORMAL',
    migrations: [{ version: 1, up: (db) => db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, data TEXT)') }],
};

// Tracks mounts created via createS3Mount so afterEach can stop their self-scheduled retry timers.
const createdMounts: Mount[] = [];

async function createS3Mount(id: string, hold?: () => () => void): Promise<{ mount: Mount; fault: FaultStorage }> {
    const { mount, fault } = await createFaultMount(OWNER_ID, TEST_DIR, id, undefined, hold);
    createdMounts.push(mount);
    return { mount, fault };
}

beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
// Stop each test's mounts so their per-queue self-scheduled retry timers don't linger (a backed-off
// upload in an outage test would otherwise keep the event loop alive after the test).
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

describe('crash-recovery durability', () => {
    test.each(['local', 'local-key'] as const)(
        'on %s a temp surviving an unclean shutdown re-syncs its unsynced bytes on the next open+close',
        async (storageType) => {
            const mount = await Mount.open(
                OWNER_ID,
                TEST_DIR,
                createTestMountConfig(`crash-recovery-${storageType}`, storageType),
                createGetLocalDatabase(TEST_DIR),
            );
            await mount.init();
            const rootId = (await mount.getRootFolder()).id;

            const containerId = await mount.createFolder(rootId, 'DocContainer', 'doc');
            const dataDbId = await mount.touchFile(containerId, 'data.db', 'application/x-sqlite3');

            const managed = await mount.createDatabase(docConfig, dataDbId);
            managed.db.insert(docSchema.items).values({ id: 1, data: 'synced' }).run();
            await mount.closeDatabase(dataDbId);
            expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(1);

            // Simulate a crash: rebuild the temp from the backing store, add an UNSYNCED row, and
            // leave it behind exactly as an unclean shutdown would (no clean close ran).
            const tempPath = mount.getTempPath(dataDbId);
            await Bun.write(tempPath, await (await mount.readFile(dataDbId))!.arrayBuffer());
            const crashTemp = new Database(tempPath);
            crashTemp.run('PRAGMA journal_mode = WAL;');
            crashTemp.run("INSERT INTO items (id, data) VALUES (2, 'unsynced')");
            crashTemp.run('PRAGMA wal_checkpoint(TRUNCATE);');
            crashTemp.close();
            for (const j of [`${tempPath}-wal`, `${tempPath}-shm`]) {
                if (existsSync(j)) unlinkSync(j);
            }

            await mount.withDatabase(docConfig, dataDbId, async () => {});
            await mount.closeDatabase(dataDbId);

            // The adopted temp counts as dirty, so the close syncs row 2 before it drops the temp.
            expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(2);
        },
    );

    test('while a document is open on local-key, the file at its key is the last synced state and has no -wal beside it', async () => {
        const mount = await Mount.open(
            OWNER_ID,
            TEST_DIR,
            createTestMountConfig('open-local-key', 'local-key'),
            createGetLocalDatabase(TEST_DIR),
        );
        await mount.init();
        createdMounts.push(mount);
        const rootId = (await mount.getRootFolder()).id;
        const containerId = await mount.createFolder(rootId, 'DocContainer', 'doc');
        const dataDbId = await mount.touchFile(containerId, 'data.db', 'application/x-sqlite3');

        const managed = await mount.createDatabase(docConfig, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'synced' }).run();
        await managed.flush();
        managed.db.insert(docSchema.items).values({ id: 2, data: 'unsynced' }).run();

        const storedFile = join(mount.dataDir, await mount.getStorageKey(dataDbId));
        expect(existsSync(`${storedFile}-wal`)).toBe(false);
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(1);
    });
});

describe('write-behind upload pipeline', () => {
    test('upload is off the request/close path; a slow PUT does not block create or close', async () => {
        const { mount, fault } = await createS3Mount('async-latency');
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);

        fault.hangWrites = true; // every PUT hangs — create or close awaiting one would time the test out
        const managed = await mount.createDatabase(docConfig, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await mount.closeDatabase(dataDbId);

        expect(pendingUploadCount(mount)).toBeGreaterThan(0); // the upload is queued, not yet done
        fault.releaseHungWrites();
        await mount.uploadQueue?.drain({ flushNow: true }); // now await the upload
        expect(pendingUploadCount(mount)).toBe(0);
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(1);
    });

    test('a failing backend keeps writes durably queued; recovery uploads them (no data loss)', async () => {
        const { mount, fault } = await createS3Mount('outage-retry');
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);

        fault.failNextWrites = 9999; // outage
        const managed = await mount.createDatabase(docConfig, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });

        expect(pendingUploadCount(mount)).toBeGreaterThan(0); // queued, not lost
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBeNull(); // nothing reached "S3"

        fault.failNextWrites = 0; // outage over
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(mount)).toBe(0);
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(1);
        expect(readdirSync(mount.stagingDir)).toHaveLength(0); // staged copies cleaned up on ack
    });

    test('last-write-wins: rapid syncs collapse to one pending row and upload the final bytes', async () => {
        const { mount, fault } = await createS3Mount('last-write-wins');
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);

        fault.failNextWrites = 9999; // hold all uploads so syncs queue up
        const managed = await mount.createDatabase(docConfig, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await managed.flush();
        managed.db.insert(docSchema.items).values({ id: 2, data: 'b' }).run();
        await managed.flush();
        await mount.uploadQueue?.drain({ flushNow: true });

        expect(pendingUploadCount(mount)).toBe(1); // one row per key, newest wins

        fault.failNextWrites = 0;
        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(2); // final state, not a stale snapshot
    });

    test('after an outage + restart, reopen recovers newest bytes from staging, not stale storage', async () => {
        // Mount 1: edit + close during an outage. Bytes are staged + queued but never reach "S3".
        const m1 = await createS3Mount('crash-staging');
        m1.fault.failNextWrites = 9999;
        await m1.mount.init();
        const { dataDbId } = await provisionDoc(m1.mount);
        const managed1 = await m1.mount.createDatabase(docConfig, dataDbId);
        managed1.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        managed1.db.insert(docSchema.items).values({ id: 2, data: 'b' }).run();
        await m1.mount.closeDatabase(dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(m1.mount, dataDbId, TEST_DIR)).toBeNull(); // not in "S3"
        // The process the restart replaces is gone: its retry timer must not race mount 2's queue.
        await m1.mount.closeAllDatabases();

        // Mount 2: a "restart" sharing the same baseDir + object store; outage still ongoing.
        const m2 = await createS3Mount('crash-staging');
        m2.fault.failNextWrites = 9999;
        await m2.mount.init(); // reconcile re-enqueues the persisted pending upload

        // Reopening must surface the staged (newest) bytes, NOT download a stale/absent object.
        expect(await readItems(m2.mount, docConfig, dataDbId)).toHaveLength(2);
        await m2.mount.closeDatabase(dataDbId);

        m2.fault.failNextWrites = 0; // outage over
        await m2.mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(m2.mount, dataDbId, TEST_DIR)).toBe(2);
    });

    test('startup reconcile resumes a persisted pending upload on a fresh mount', async () => {
        const m1 = await createS3Mount('reconcile');
        m1.fault.failNextWrites = 9999;
        await m1.mount.init();
        const { dataDbId } = await provisionDoc(m1.mount);
        const managed1 = await m1.mount.createDatabase(docConfig, dataDbId);
        managed1.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await m1.mount.closeDatabase(dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m1.mount)).toBeGreaterThan(0);
        // The dead process retries nothing. Left open, its jittered retry lands between m2's uploads
        // and backs a row off into the future, so m2's drain ends with that row still pending.
        await m1.mount.closeAllDatabases();

        // Restart with a healthy backend: init() reconciles + kicks the drain.
        const m2 = await createS3Mount('reconcile');
        await m2.mount.init();
        await m2.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m2.mount)).toBe(0);
        expect(await countBackingRows(m2.mount, dataDbId, TEST_DIR)).toBe(1);
    });

    test('permanent delete cancels queued uploads so they cannot resurrect the object', async () => {
        const { mount, fault } = await createS3Mount('delete-cancel');
        await mount.init();
        const { containerId, dataDbId } = await provisionDoc(mount);

        fault.failNextWrites = 9999;
        const managed = await mount.createDatabase(docConfig, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await mount.closeDatabase(dataDbId); // also enqueues a close-time version snapshot
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(mount)).toBeGreaterThan(0);

        // Permanently delete the whole doc — recursively cancels every queued upload + staged copy.
        const key = await mount.getStorageKey(dataDbId);
        await mount.deletePath(containerId);
        expect(pendingUploadCount(mount)).toBe(0);
        expect(readdirSync(mount.stagingDir)).toHaveLength(0);

        fault.failNextWrites = 0;
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(await fault.exists(key)).toBe(false); // never resurrected
    });

    test('shutdown flush drains the queue within its deadline before metadata.db closes', async () => {
        const { mount, fault } = await createS3Mount('shutdown-flush');
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);

        fault.writeDelayMs = 150; // slow but working
        const managed = await mount.createDatabase(docConfig, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        // Leave the doc OPEN: closeAllDatabases must close it (final enqueue) AND flush.

        setShutdownDrainDeadline(Date.now() + 5_000);
        await mount.closeAllDatabases();
        setShutdownDrainDeadline(null);

        expect(pendingUploadCount(mount)).toBe(0);
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(1);
    });

    test('shutdown flush is bounded under a slow-AND-failing backend (the real incident shape)', async () => {
        const { mount, fault } = await createS3Mount('shutdown-bounded');
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);

        fault.writeDelayMs = 2_000; // slow…
        fault.failNextWrites = 9999; // …then 503 — Hetzner's degraded shape, not an instant fail
        const managed = await mount.createDatabase(docConfig, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();

        setShutdownDrainDeadline(Date.now() + 300);
        const start = Bun.nanoseconds();
        await mount.closeAllDatabases();
        const elapsedMs = (Bun.nanoseconds() - start) / 1_000_000;
        setShutdownDrainDeadline(null);

        // The flush stops waiting at the deadline, not after the 2 s PUT in flight; that row replays on boot.
        expect(elapsedMs).toBeLessThan(2_000);
        expect(pendingUploadCount(mount)).toBeGreaterThan(0); // left queued for boot replay
    });

    test('a version snapshot captures current bytes from staging, not the stale stored object', async () => {
        const { mount, fault } = await createS3Mount('version-staging');
        await mount.init();
        const { containerId, dataDbId } = await provisionDoc(mount);

        // Baseline {1} fully uploaded + acked → "S3" holds {1}.
        const managed = await mount.createDatabase(docConfig, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await managed.flush();
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(1);

        // Outage + a new write {2}: the live/staged state is {1,2} but "S3" is still {1}.
        fault.failNextWrites = 9999;
        managed.db.insert(docSchema.items).values({ id: 2, data: 'b' }).run();
        await managed.flush();

        // Snapshot while stale: the version must reflect {1,2} (from staging), not the {1} in storage.
        await snapshotContainerDataDb(mount, containerId, DEFAULT_RETENTION);
        const versionsId = (await mount.getChildByName(containerId, 'versions'))!.id;
        const versionId = (await mount.listFolder(versionsId))[0].id;

        fault.failNextWrites = 0;
        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });

        expect(await countBackingRows(mount, versionId, TEST_DIR)).toBe(2); // current bytes, not stale {1}
    });

    test('a delete landing during an in-flight PUT does not resurrect the deleted object', async () => {
        const { mount, fault } = await createS3Mount('resurrect-guard');
        await mount.init();
        const { containerId, dataDbId } = await provisionDoc(mount);
        const key = buildStorageKey(dataDbId, 'data.db');

        const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await mount.closeDatabase(dataDbId); // enqueue

        fault.parkWrites = true; // hold the PUT in flight (its body was already read up-front)
        const draining = mount.uploadQueue?.drain({ flushNow: true });
        await fault.waitForParked((p) => p.key === key); // performUpload is inside storage.write
        await mount.deletePath(containerId); // cancel + storage.delete while the PUT is in flight
        await fault.releaseOldestParked(); // the PUT lands → the guard must delete what it resurrected
        await draining;

        expect(pendingUploadCount(mount)).toBe(0);
        expect(await fault.exists(key)).toBe(false); // NOT resurrected
        expect(readdirSync(mount.stagingDir)).toHaveLength(0);
    });

    test('a container with two managed DBs (data.db + comments.db) both upload under the queue', async () => {
        const { mount, fault } = await createS3Mount('two-managed-dbs');
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;
        const containerId = await mount.createFolder(rootId, 'room', 'chat');
        const dataDbId = await mount.touchFile(containerId, 'data.db', 'application/x-sqlite3');
        const commentsId = await mount.touchFile(containerId, 'comments.db', 'application/x-sqlite3');

        fault.failNextWrites = 9999; // outage holds both
        const data = await mount.createDatabase(docConfigNoSnap, dataDbId);
        data.db.insert(docSchema.items).values({ id: 1, data: 'd' }).run();
        await mount.closeDatabase(dataDbId);
        const comments = await mount.createDatabase(docConfigNoSnap, commentsId);
        comments.db.insert(docSchema.items).values({ id: 1, data: 'c' }).run();
        await mount.closeDatabase(commentsId);
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(mount)).toBe(2); // two distinct keys queued, no collision

        fault.failNextWrites = 0; // recovery uploads both
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(mount)).toBe(0);
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(1);
        expect(await countBackingRows(mount, commentsId, TEST_DIR)).toBe(1);
    });

    test('reconcile resumes the real pending upload and sweeps an orphan staging file', async () => {
        const m1 = await createS3Mount('reconcile-orphan');
        m1.fault.failNextWrites = 9999;
        await m1.mount.init();
        const { dataDbId } = await provisionDoc(m1.mount);
        const managed = await m1.mount.createDatabase(docConfigNoSnap, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await m1.mount.closeDatabase(dataDbId);
        await m1.mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(m1.mount)).toBe(1);

        // Plant an orphan staging file (a crash between stageCopy and the row insert leaves one).
        const orphan = join(m1.mount.stagingDir, `${crypto.randomUUID()}.db`);
        await Bun.write(orphan, 'garbage-referenced-by-no-row');
        expect(readdirSync(m1.mount.stagingDir)).toHaveLength(2);
        // The dead process retries nothing (see 'startup reconcile resumes' above).
        await m1.mount.closeAllDatabases();

        // Restart sharing the same baseDir: reconcile keeps the referenced staging, sweeps the orphan.
        const m2 = await createS3Mount('reconcile-orphan');
        m2.fault.failNextWrites = 9999;
        await m2.mount.init();
        expect(pendingUploadCount(m2.mount)).toBe(1);
        expect(existsSync(orphan)).toBe(false);
        expect(readdirSync(m2.mount.stagingDir)).toHaveLength(1);

        m2.fault.failNextWrites = 0; // and the real one still uploads
        await m2.mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(m2.mount, dataDbId, TEST_DIR)).toBe(1);
    });

    // A PUT on the wire holds the Home, so an idle close only begins once the last one ended. A close that
    // meets one closes a held Home, such as an eviction for a restore. It waits for the PUT, so the PUT
    // can't land after the close, and the drain then bails without its ack and leaves the row for replay.
    test('a PUT on the wire holds the Home, and a close that meets one waits for it', async () => {
        let holds = 0;
        const { mount, fault } = await createS3Mount('idle-teardown', () => {
            holds++;
            return () => holds--;
        });
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);
        const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await mount.closeDatabase(dataDbId); // enqueue; mount still live

        fault.parkWrites = true; // hold the PUT in flight
        const draining = mount.uploadQueue?.drain(); // background drain, no flush
        await fault.waitForParked(() => true);
        expect(holds).toBe(1);
        const closing = mount.closeAllDatabases();
        expect(await settlesWithin([closing], STALL_BOUND_MS)).toBe(false);
        await fault.landAllRemaining();
        await closing;
        await draining;

        expect(holds).toBe(0);
        expect(pendingUploadCount(mount)).toBeGreaterThan(0); // row preserved for replay on reopen
    });
});

describe("the freshest bytes survive a copy, a data-dir move and a restart's temp sweep", () => {
    test('copying a doc container with a pending (un-acked) data.db upload copies the fresh staged bytes, not the stale storage object', async () => {
        const { mount, fault } = await createS3Mount('copy-pending');
        await mount.init();
        const { containerId, dataDbId } = await provisionDoc(mount);
        const rootId = (await mount.getRootFolder()).id;

        // Baseline {1} fully acked → "S3" holds {1}.
        const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await managed.flush();
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(1);

        // A new write {2} whose upload is HELD in-flight: the staged {1,2} copy + pending row exist,
        // but "S3" is still {1}. Park that PUT; unpark once it is parked so the copy's own writes
        // land on a healthy backend.
        fault.parkWrites = true;
        managed.db.insert(docSchema.items).values({ id: 2, data: 'b' }).run();
        await managed.flush();
        await fault.waitForParked((p) => p.key === buildStorageKey(dataDbId, 'data.db'));
        fault.parkWrites = false;
        expect(pendingUploadCount(mount)).toBe(1);
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(1); // "S3" still stale {1}

        // readFile is freshest-first (the seam behind downloadFile / receiveCopy): it must surface
        // the staged {1,2}, not the stale {1} in storage.
        expect(await countRowsInFile(await mount.readFile(dataDbId), TEST_DIR)).toBe(2);
        // readRange is freshest-first too (the seam behind Range GETs and content extraction); a slice
        // is a Blob without exists(), so compare bytes against the staged copy instead of counting rows.
        const stagedBytes = Buffer.from(await (await mount.readFile(dataDbId))!.arrayBuffer());
        const rangedBytes = Buffer.from(await (await mount.readRange(dataDbId, 0, stagedBytes.length))!.arrayBuffer());
        expect(rangedBytes.equals(stagedBytes)).toBe(true);

        // Copy the whole container: the recursion into data.db must copy the staged {1,2}, not "S3" {1}.
        const { path: copy } = await mount.copyPath(
            mount,
            await mount.listCopy(await mount.getActivePath(containerId)),
            rootId,
            'doc-copy',
            (pathId) => mount.deletePath(pathId),
            TEST_ACTOR,
        );
        const copiedDataDb = (await mount.getChildByName(copy.id, 'data.db'))!;
        expect(await countBackingRows(mount, copiedDataDb.id, TEST_DIR)).toBe(2);

        // Duplicate-then-delete-original preserves the copied data.
        await mount.deletePath(containerId);
        expect(await countBackingRows(mount, copiedDataDb.id, TEST_DIR)).toBe(2);
        await fault.landAllRemaining(); // the held PUT lands on a cancelled row: deleted again, not resurrected
    });

    test('a data-dir relocation keeps pending uploads (stagingPath resolves against the current stagingDir)', async () => {
        const id = `relocate-${crypto.randomUUID()}`;
        // The "S3" backing store is remote — a host migration does NOT move it; only the local data dir moves.
        const backing = new FaultStorage(new LocalStorage(join(TEST_DIR, `backing-${id}`)));
        const config = createS3MountConfig(id);

        // Original data dir A: stage a pending upload during an outage so it survives to relocation time.
        const baseA = join(TEST_DIR, `relocate-A-${id}`);
        const mountA = await openFaultMount(OWNER_ID, baseA, config, createGetLocalDatabase(baseA), {
            storage: backing,
        });
        createdMounts.push(mountA);
        backing.failNextWrites = 9999;
        await mountA.init();
        const { dataDbId } = await provisionDoc(mountA);
        const managed = await mountA.createDatabase(docConfigNoSnap, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await mountA.closeDatabase(dataDbId);
        await mountA.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(mountA)).toBe(1);
        await mountA.closeAllDatabases(); // idle teardown — leaves the row + staged copy for replay

        // Relocate: move the local data dir A → B (host migration / restore-from-backup). metadata.db
        // and staging/ move together; the "S3" backing is unchanged.
        const baseB = join(TEST_DIR, `relocate-B-${id}`);
        mkdirSync(baseB, { recursive: true });
        renameSync(join(baseA, 'mounts'), join(baseB, 'mounts'));

        const mountB = await openFaultMount(OWNER_ID, baseB, config, createGetLocalDatabase(baseB), {
            storage: backing,
        });
        createdMounts.push(mountB);
        await mountB.init(); // reconcile: the basename resolves against B's stagingDir → row survives

        expect(pendingUploadCount(mountB)).toBe(1); // the pending upload was NOT dropped by the move
        expect(readdirSync(mountB.stagingDir)).toHaveLength(1); // its staged bytes were not swept

        backing.failNextWrites = 0; // outage over — the relocated upload still drains
        await mountB.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(mountB)).toBe(0);
        expect(await countBackingRows(mountB, dataDbId, TEST_DIR)).toBe(1);
    });

    test('a pending row is a name in staging: an absolute path names nothing, so the file there is not uploaded', async () => {
        const { mount, fault } = await createS3Mount('absolute-staging-path');
        await mount.init();
        const outside = join(TEST_DIR, `outside-${crypto.randomUUID()}`);
        writeFileSync(outside, 'a file of this host');
        const db = new Database(join(dirname(mount.stagingDir), 'metadata.db'));
        db.run(
            "INSERT INTO pending_uploads (storageKey, stagingPath, enqueuedAt, nextAttemptAt) VALUES ('stolen', ?, 0, 0)",
            [outside],
        );
        db.close();
        mount.uploadQueue?.reconcile();
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(mount)).toBe(0);
        expect(await fault.exists('stolen')).toBe(false);
        expect(readFileSync(outside, 'utf8')).toBe('a file of this host');
    });

    // downloadToTemp's staged branch, as mount.test.ts pins its stored one: handleApiError answers a raw error 500.
    test('a local tmp/ failure reading a pending staged copy is no storage outage', async () => {
        const { mount, fault } = await createS3Mount('download-staged-local-failure');
        fault.failNextWrites = 9999;
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);
        const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(existsSync(mount.pendingStagedCopy(await mount.getStorageKey(dataDbId)) ?? '')).toBe(true);

        const tempId = crypto.randomUUID();
        // A non-empty directory at the temp path: the rename of the staged copy's side file onto it fails.
        mkdirSync(join(mount.getTempPath(tempId), 'blocker'), { recursive: true });
        const before = readdirSync(mount.tmpDir);
        const error = await rejectionOf(mount.downloadToTemp(dataDbId, tempId));
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(ApiError);
        expect(readdirSync(mount.tmpDir)).toEqual(before);
    });

    // The older stored object in its place would be edited and staged over the newer bytes.
    test.skipIf(process.getuid?.() === 0)(
        'a read or an open of an unreadable staged copy fails instead of serving the older stored object',
        async () => {
            const { mount, fault } = await createS3Mount('staged-unreadable');
            await mount.init();
            const { dataDbId } = await provisionDoc(mount);
            const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
            managed.db.insert(docSchema.items).values({ id: 1, data: 'stored' }).run();
            await managed.flush();
            await mount.uploadQueue?.drain({ flushNow: true });
            fault.failNextWrites = 9999;
            managed.db.insert(docSchema.items).values({ id: 2, data: 'staged' }).run();
            await mount.closeDatabase(dataDbId);
            await mount.uploadQueue?.drain({ flushNow: true });
            expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(1);

            const staged = present(mount.pendingStagedCopy(await mount.getStorageKey(dataDbId)), 'the staged copy');
            await whileUnreadable(staged, 'folder', async () => {
                expect(await statusOf(mount.readBytes(dataDbId))).toBe(503);
                expect(await statusOf(readItems(mount, docConfigNoSnap, dataDbId))).toBe(503);
            });

            expect((await readItems(mount, docConfigNoSnap, dataDbId)).map((row) => row.data)).toEqual([
                'stored',
                'staged',
            ]);
        },
    );

    test("a delayed restart preserves an open doc's crash-recovery temp but sweeps stale transient temps", async () => {
        const { mount } = await createS3Mount('tmp-sweep-restart');
        await mount.init();
        const { dataDbId } = await provisionDoc(mount); // dataDbId is a live paths.id

        // A crash-recovery working copy: a temp named after the LIVE data.db pathId. A transient
        // stream/upload temp: named after a random id that is NOT a paths row. Both aged past 1h.
        const recoveryTemp = mount.getTempPath(dataDbId);
        await Bun.write(recoveryTemp, 'live-doc-working-copy');
        const orphanTemp = mount.getTempPath(crypto.randomUUID());
        await Bun.write(orphanTemp, 'stale-transient-temp');
        const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
        utimesSync(recoveryTemp, old, old);
        utimesSync(orphanTemp, old, old);

        // A restart sharing the same baseDir re-runs the init-time tmp sweep.
        const m2 = await createS3Mount('tmp-sweep-restart');
        await m2.mount.init();

        expect(existsSync(recoveryTemp)).toBe(true); // recovery temp survives for reopen to adopt
        expect(existsSync(orphanTemp)).toBe(false); // transient temp still swept
    });

    test("a delayed restart keeps a crash temp's -wal, so its unsynced rows are recovered", async () => {
        const { mount } = await createS3Mount('tmp-sweep-wal');
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);
        const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
        for (let i = 0; i < 600; i++) {
            managed.db
                .insert(docSchema.items)
                .values({ id: i, data: 'x'.repeat(100) })
                .run();
        }
        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });

        // The crash image: the synced main file, and 100 unsynced rows only in the -wal.
        const tempPath = mount.getTempPath(dataDbId);
        await Bun.write(tempPath, mount.storage.read(await mount.getStorageKey(dataDbId)));
        const crashed = new Database(tempPath);
        crashed.run('PRAGMA journal_mode = WAL;');
        crashed.run('PRAGMA wal_autocheckpoint = 0;');
        const insert = crashed.prepare('INSERT INTO items (id, data) VALUES (?, ?)');
        for (let i = 600; i < 700; i++) insert.run(i, 'x'.repeat(100));
        insert.finalize();
        const imagePath = join(TEST_DIR, `crash-image-${crypto.randomUUID()}`);
        copyFileSync(tempPath, imagePath);
        copyFileSync(`${tempPath}-wal`, `${imagePath}-wal`);
        crashed.close();
        renameSync(imagePath, tempPath);
        renameSync(`${imagePath}-wal`, `${tempPath}-wal`);
        const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
        utimesSync(tempPath, old, old);
        utimesSync(`${tempPath}-wal`, old, old);

        const m2 = await createS3Mount('tmp-sweep-wal');
        await m2.mount.init();
        expect(await readItems(m2.mount, docConfigNoSnap, dataDbId)).toHaveLength(700);
    });
});

describe('per-destination upload concurrency', () => {
    test('each S3 destination gets its own semaphore; the same destination shares one', () => {
        // Distinct Semaphore instances per destination ⇒ independent permit pools ⇒ a slow/down
        // provider only backs up its own uploads and never blocks uploads to other destinations.
        const bucketA = getUploadSemaphore('https://s3.example//bucket-a');
        const bucketAAgain = getUploadSemaphore('https://s3.example//bucket-a');
        const bucketB = getUploadSemaphore('https://s3.example//bucket-b');
        expect(bucketA).toBe(bucketAAgain);
        expect(bucketA).not.toBe(bucketB);
    });
});

// A failed GET leaves an empty temp. Recovery refuses an empty, invalid or collapsed temp and fetches the
// stored object again, so an empty database never overwrites real data.
describe('data-loss guard — crash recovery must not overwrite a good object with an empty temp', () => {
    test('a 0-byte crash temp is discarded; the stored object is re-fetched, not wiped', async () => {
        const { mount } = await createS3Mount('empty-temp-guard');
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);

        // A real, fully-uploaded stored object {1,2,3}.
        const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
        managed.db
            .insert(docSchema.items)
            .values([
                { id: 1, data: 'a' },
                { id: 2, data: 'b' },
                { id: 3, data: 'c' },
            ])
            .run();
        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(3);

        // Unclean shutdown leaves a poison temp: a 0-byte file from an interrupted/empty GET.
        await Bun.write(mount.getTempPath(dataDbId), new Uint8Array(0));

        // Reopen must recover the real object, not adopt the empty temp as a fresh doc.
        expect(await readItems(mount, docConfigNoSnap, dataDbId)).toHaveLength(3);

        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(3); // good object intact, not overwritten
    });

    test.skipIf(process.getuid?.() === 0).each(['folder', 'file'] as const)(
        'a crash temp behind a locked %s fails the open, and the next one still recovers its unsynced edit',
        async (locked) => {
            const { mount } = await createS3Mount(`crash-temp-locked-${locked}`);
            await mount.init();
            const { dataDbId } = await provisionDoc(mount);
            const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
            managed.db.insert(docSchema.items).values({ id: 1, data: 'stored' }).run();
            await mount.closeDatabase(dataDbId);
            await mount.uploadQueue?.drain({ flushNow: true });

            const tempPath = mount.getTempPath(dataDbId);
            await Bun.write(tempPath, mount.storage.read(await mount.getStorageKey(dataDbId)));
            const crashed = new Database(tempPath);
            crashed.run('PRAGMA journal_mode = DELETE;');
            crashed.run("INSERT INTO items (id, data) VALUES (2, 'unsynced')");
            crashed.close();

            await whileUnreadable(tempPath, locked, async () => {
                const error = await rejectionOf(readItems(mount, docConfigNoSnap, dataDbId));
                expect(error.message).toContain('EACCES');
            });

            expect((await readItems(mount, docConfigNoSnap, dataDbId)).map((row) => row.data)).toEqual([
                'stored',
                'unsynced',
            ]);
        },
    );

    test('a valid but content-empty temp does not collapse a larger stored object', async () => {
        const { mount } = await createS3Mount('collapse-temp-guard');
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);

        // Stored object with substantial content (well above the small-doc floor).
        const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
        for (let i = 0; i < 500; i++) {
            managed.db
                .insert(docSchema.items)
                .values({ id: i, data: 'x'.repeat(1000) })
                .run();
        }
        await managed.flush();
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(500);
        await mount.closeDatabase(dataDbId);

        // Poison temp: a valid but freshly initialized (0-row) SQLite, which passes a header check but is a
        // tiny fraction of the stored object. Built the way the code creates a fresh db.
        const emptyTemp = new ManagedDatabase(docConfigNoSnap, mount.getTempPath(dataDbId));
        await emptyTemp.open(0);
        await emptyTemp.close({ skipFinalSnapshot: true });

        expect(await readItems(mount, docConfigNoSnap, dataDbId)).toHaveLength(500);

        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(await countBackingRows(mount, dataDbId, TEST_DIR)).toBe(500); // not collapsed to empty
    });

    test('a crash temp whose rows are still in its -wal is recovered, not discarded as collapsed', async () => {
        const { mount } = await createS3Mount('wal-held-recovery');
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);
        const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
        for (let i = 0; i < 500; i++) {
            managed.db
                .insert(docSchema.items)
                .values({ id: i, data: 'x'.repeat(1000) })
                .run();
        }
        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });

        // The crash image: a small main file, and every row plus one unsynced edit only in the -wal.
        const tempPath = mount.getTempPath(dataDbId);
        const fresh = new ManagedDatabase(docConfigNoSnap, tempPath);
        await fresh.open(0);
        await fresh.close({ skipFinalSnapshot: true });
        const crashed = new Database(tempPath);
        crashed.run('PRAGMA journal_mode = WAL;');
        crashed.run('PRAGMA wal_autocheckpoint = 0;');
        const insert = crashed.prepare('INSERT INTO items (id, data) VALUES (?, ?)');
        for (let i = 0; i <= 500; i++) insert.run(i, 'x'.repeat(1000));
        insert.finalize();
        const imagePath = join(TEST_DIR, `crash-image-${crypto.randomUUID()}`);
        copyFileSync(tempPath, imagePath);
        copyFileSync(`${tempPath}-wal`, `${imagePath}-wal`);
        crashed.close();
        renameSync(imagePath, tempPath);
        renameSync(`${imagePath}-wal`, `${tempPath}-wal`);

        expect(await readItems(mount, docConfigNoSnap, dataDbId)).toHaveLength(501);
    });

    // A WAL an older session of the doc left beside its temp. SQLite replays a -wal into whatever main
    // file sits at that path, so a re-fetched object silently reverts to the stale rows, integrity ok.
    async function plantStaleWal(tempPath: string): Promise<void> {
        const sourcePath = join(TEST_DIR, `stale-wal-${crypto.randomUUID()}.db`);
        const fresh = new ManagedDatabase(docConfigNoSnap, sourcePath);
        await fresh.open(0);
        await fresh.close({ skipFinalSnapshot: true });
        const source = new Database(sourcePath);
        source.run('PRAGMA journal_mode = WAL;');
        source.run('PRAGMA wal_autocheckpoint = 0;');
        source.run("INSERT INTO items (id, data) VALUES (1, 'stale')");
        copyFileSync(`${sourcePath}-wal`, `${tempPath}-wal`);
        source.close();
    }

    async function provisionStoredAbc(mount: Mount): Promise<string> {
        const { dataDbId } = await provisionDoc(mount);
        const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
        managed.db
            .insert(docSchema.items)
            .values([
                { id: 1, data: 'a' },
                { id: 2, data: 'b' },
                { id: 3, data: 'c' },
            ])
            .run();
        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });
        return dataDbId;
    }

    test('a discarded crash temp takes its -wal with it, so the re-fetched object is not reverted', async () => {
        const { mount } = await createS3Mount('stale-wal-discard');
        await mount.init();
        const dataDbId = await provisionStoredAbc(mount);

        const tempPath = mount.getTempPath(dataDbId);
        await Bun.write(tempPath, new Uint8Array(0));
        await plantStaleWal(tempPath);

        expect((await readItems(mount, docConfigNoSnap, dataDbId)).map((row) => row.data)).toEqual(['a', 'b', 'c']);
    });

    test('a failed download takes the -wal beside its temp with it', async () => {
        const { mount, fault } = await createS3Mount('stale-wal-failed-download');
        await mount.init();
        const dataDbId = await provisionStoredAbc(mount);

        const tempPath = mount.getTempPath(dataDbId);
        await plantStaleWal(tempPath);
        const storageKey = await mount.getStorageKey(dataDbId);
        fault.failReadKeys.add(storageKey);
        expect(await statusOf(readItems(mount, docConfigNoSnap, dataDbId))).toBe(503);
        fault.failReadKeys.delete(storageKey);

        expect((await readItems(mount, docConfigNoSnap, dataDbId)).map((row) => row.data)).toEqual(['a', 'b', 'c']);
    });

    test('a download over an orphan -wal beside the temp path yields the stored object', async () => {
        const { mount } = await createS3Mount('orphan-wal-download');
        await mount.init();
        const dataDbId = await provisionStoredAbc(mount);
        await plantStaleWal(mount.getTempPath(dataDbId));

        expect((await readItems(mount, docConfigNoSnap, dataDbId)).map((row) => row.data)).toEqual(['a', 'b', 'c']);
    });

    test('a download refuses to write when an orphan -wal beside the temp path cannot be removed', async () => {
        const { mount } = await createS3Mount('stuck-wal-download');
        await mount.init();
        const dataDbId = await provisionStoredAbc(mount);
        mkdirSync(`${mount.getTempPath(dataDbId)}-wal`, { recursive: true });

        expect((await rejectionOf(mount.downloadToTemp(dataDbId, dataDbId))).message).toContain('-wal');
    });

    test('a staged-copy recovery over an orphan -wal beside the temp path yields the staged bytes', async () => {
        const { mount, fault } = await createS3Mount('orphan-wal-staged');
        await mount.init();
        const dataDbId = await provisionStoredAbc(mount);
        fault.failNextWrites = 9999;
        await mount.withDatabase(docConfigNoSnap, dataDbId, async (managed) => {
            managed.db.insert(docSchema.items).values({ id: 4, data: 'd' }).run();
        });
        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(mount)).toBeGreaterThan(0);
        await plantStaleWal(mount.getTempPath(dataDbId));

        expect((await readItems(mount, docConfigNoSnap, dataDbId)).map((row) => row.data)).toEqual([
            'a',
            'b',
            'c',
            'd',
        ]);
        fault.failNextWrites = 0;
    });

    test('an open whose staged copy the ack unlinks before the read opens from the stored object', async () => {
        const { mount, fault } = await createS3Mount('staged-acked-open');
        await mount.init();
        const dataDbId = await provisionStoredAbc(mount);
        fault.failNextWrites = 9999;
        await mount.withDatabase(docConfigNoSnap, dataDbId, async (managed) => {
            managed.db.insert(docSchema.items).values({ id: 4, data: 'd' }).run();
        });
        await mount.closeDatabase(dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(mount)).toBeGreaterThan(0);
        fault.failNextWrites = 0;

        // The retry lands and unlinks the staged copy after the open picked it.
        const replaceTempFrom = tempFiles.replaceTempFrom;
        const spy = spyOn(tempFiles, 'replaceTempFrom').mockImplementationOnce(async (mount, tempId, source) => {
            await mount.uploadQueue?.drain({ flushNow: true });
            return replaceTempFrom(mount, tempId, source);
        });
        try {
            expect(await readItems(mount, docConfigNoSnap, dataDbId)).toHaveLength(4);
        } finally {
            spy.mockRestore();
        }
    });
});

describe("a hung reindex or PUT never stalls a mount's close or its upload queue", () => {
    // closeAllDatabases must await the reindex drain before its close sweep. A late
    // extract reads a doc DB with mount.withDatabase, which leaves it open for the idle close; if
    // teardown returns before that open, the DB lands in the cache after the sweep and leaks forever.
    test('closeAllDatabases awaits the reindex drain so a late extract-opened DB is not leaked', async () => {
        let extractEntered!: () => void;
        const entered = new Promise<void>((r) => (extractEntered = r));
        let releaseExtract!: () => void;
        const gate = new Promise<void>((r) => (releaseExtract = r));
        let leakDbId = '';

        // Gate BEFORE the open so the open can be forced to land after teardown clears the cache.
        const extract: ContentExtractor = async (m) => {
            extractEntered();
            await gate;
            await m.withDatabase(docConfigNoSnap, leakDbId, async () => {});
            return '';
        };

        const mount = await Mount.open(
            OWNER_ID,
            TEST_DIR,
            createTestMountConfig(`reindex-teardown-${crypto.randomUUID()}`, 'local'),
            createGetLocalDatabase(TEST_DIR),
            extract,
        );
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;

        // A real data.db for the extractor to (re)open mid-drain (created, then evicted from the cache).
        const containerId = await mount.createFolder(rootId, 'leak-doc', 'doc');
        leakDbId = await mount.touchFile(containerId, 'data.db', 'application/x-sqlite3');
        await mount.createDatabase(docConfigNoSnap, leakDbId);
        await mount.closeDatabase(leakDbId);

        // A searchable text file dirties a row → the reindexer drains it → extract runs and parks.
        await seedFile(mount, rootId, 'note.txt', 'text/plain', 5, Buffer.from('hello'));
        const draining = mount.reindexQueue?.drain(); // handle to the in-flight drain loop
        await entered; // extract is parked at the gate, before its open

        const documentDbs = mount.documentDbs;

        // Tear down while the extract is mid-flight, then let it open its DB. The teardown awaits the
        // drain, so the opened DB lands in the cache and the close pass closes it.
        const closing = mount.closeAllDatabases();
        releaseExtract();
        await closing;
        await draining;

        expect(documentDbs.size).toBe(0);
    });

    // A PUT that never resolves must hit the queue's client-side timeout and be treated as
    // a failure (back off, release the semaphore, advance the loop), not hang the drain forever.
    test('a hung PUT times out and backs off instead of stalling the queue', async () => {
        const { mount, fault } = await createS3Mount(`put-timeout-${crypto.randomUUID()}`);
        await mount.init();
        const { dataDbId } = await provisionDoc(mount);

        const managed = await mount.createDatabase(docConfigNoSnap, dataDbId);
        await mount.uploadQueue?.drain({ flushNow: true }); // ack the create-time schema PUT
        const writesBefore = fault.writeCount;

        // The injected write never resolves, so only the PUT deadline can settle it.
        fault.hangWrites = true;
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        const { started: closed } = await passPutDeadline(
            () => mount.closeDatabase(dataDbId), // enqueues the upload
            () => fault.writeCount > writesBefore,
        );
        await closed;

        // The PUT deadline fired, so performUpload treats it as a failure and backs off, and this drain returns.
        await mount.uploadQueue?.drain();

        expect(fault.writeCount).toBe(writesBefore + 1); // the PUT was attempted once…
        expect(pendingUploadCount(mount)).toBe(1); // …and left queued (backed off), not hung/cleared

        fault.releaseHungWrites(); // settle the orphaned PUT so nothing lingers
    });

    // Batch-2 review: close() awaits the in-flight drain, whose extract does unbounded storage GETs
    // via the doc loaders — the same black-hole class the PUT ceiling exists for, and idle-home
    // eviction has no SIGKILL backstop. The await must be bounded so teardown proceeds past a hung
    // extract (accepting it as leaked, no worse than the pre-6b leak).
    test('a hung extract cannot park closeAllDatabases forever (bounded reindex close)', async () => {
        let extractEntered!: () => void;
        const entered = new Promise<void>((r) => (extractEntered = r));

        // Models an extract parked on a black-holed storage GET — never resolves.
        const extract: ContentExtractor = async () => {
            extractEntered();
            return new Promise<string>(() => {});
        };

        const mount = await Mount.open(
            OWNER_ID,
            TEST_DIR,
            createTestMountConfig(`reindex-close-timeout-${crypto.randomUUID()}`, 'local'),
            createGetLocalDatabase(TEST_DIR),
            extract,
        );
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;

        // A searchable file dirties a row; the create's kick starts the drain, which parks in extract.
        await seedFile(mount, rootId, 'note.txt', 'text/plain', 5, Buffer.from('hello'));
        await entered;

        // The close waits out its real deadline on fake time, not the parked drain.
        let closed: Promise<void> | undefined;
        jest.useFakeTimers();
        try {
            closed = mount.closeAllDatabases();
            for (let turn = 0; jest.getTimerCount() === 0 && turn < 1_000; turn++) await eventLoopTurn();
            jest.advanceTimersByTime(10 * 60_000);
        } finally {
            jest.useRealTimers();
        }
        expect(await settlesWithin([closed], SETTLE_BOUND_MS)).toBe(true);
    });
});
