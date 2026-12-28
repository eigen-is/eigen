import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseConfig } from '../../lib/core';
import type { Mount } from '../../lib/mount/mount';
import { deleteVersions } from '../../lib/versioning/delete';
import { listVersions } from '../../lib/versioning/list';
import { DAY_MS, DEFAULT_RETENTION, HOUR_MS } from '../../lib/versioning/retention';
import { saveVersion } from '../../lib/versioning/save';
import { replaceContainerDataDb, trySnapshotContainerDataDb } from '../../lib/versioning/snapshot';
import { formatSnapshotTimestamp } from '../../lib/versioning/timestamp';
import { VERSIONS_FOLDER_NAME } from '../../lib/versioning/versions-folder';
import { MARKER_DB_CONFIG, readMarkers } from '../backup/backup-test-helpers';
import {
    createFaultMount,
    createGetLocalDatabase,
    docSchema,
    openFaultMount,
    provisionDoc,
} from '../fault-storage-helpers';
import { createTestMountConfig } from '../mount-test-helpers';
import { TEST_DATA_DIR } from '../test-env';

const TEST_DIR = join(TEST_DATA_DIR, 'versioning-snapshot');
const OWNER_ID = 'test-owner-id';
const MINUTE_MS = 60_000;
const NINE_O_CLOCK = Date.parse('2026-12-01T09:00:00.000Z');

const VERSIONED_CONFIG: DatabaseConfig<typeof docSchema> = {
    ...MARKER_DB_CONFIG,
    snapshot: { policy: DEFAULT_RETENTION, writesPerSnapshot: 100 },
};

// Closed after each test so no mount's upload-queue retry timer outlives it.
const mounts: Mount[] = [];

beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
afterEach(async () => {
    setSystemTime();
    for (const mount of mounts) await mount.closeAllDatabases();
    mounts.length = 0;
});
afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

describe('replaceContainerDataDb on an s3 mount', () => {
    test('keeps the row, and its bytes win over an earlier upload that lands after them', async () => {
        const { mount, fault } = await createFaultMount(OWNER_ID, TEST_DIR, 'replace-s3');
        mounts.push(mount);
        await mount.init();
        const { containerId, dataDbId } = await provisionDoc(mount);
        const managed = await mount.createDatabase(MARKER_DB_CONFIG, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'live' }).run();
        const sourcePath = join(TEST_DIR, 'restored.db');
        const source = new Database(sourcePath, { create: true });
        source.run('CREATE TABLE items (id INTEGER PRIMARY KEY, data TEXT)');
        source.run("INSERT INTO items (id, data) VALUES (1, 'restored')");
        source.close();

        // An upload of 'live' is still on the wire when the restore writes, and lands after it.
        await mount.uploadQueue?.drain({ flushNow: true });
        fault.parkWrites = true;
        await managed.flush();
        const storageKey = await mount.getStorageKey(dataDbId);
        await fault.waitForParked((parked) => parked.key === storageKey);
        fault.parkWrites = false;
        await replaceContainerDataDb(mount, containerId, sourcePath);
        await fault.landAllRemaining();
        await mount.uploadQueue?.drain({ flushNow: true });

        expect((await mount.getChildByName(containerId, 'data.db'))?.id).toBe(dataDbId);
        const stored = join(TEST_DIR, 'stored.db');
        await Bun.write(stored, mount.storage.read(storageKey));
        expect(readMarkers(stored)).toEqual(['restored']);
    });
});

describe.each(['local', 'local-key', 's3'] as const)('versions on a %s mount', (storageType) => {
    async function versionedDoc(name: string) {
        const id = `${name}-${storageType}`;
        const mount =
            storageType === 's3'
                ? (await createFaultMount(OWNER_ID, TEST_DIR, id)).mount
                : await openFaultMount(
                      OWNER_ID,
                      TEST_DIR,
                      createTestMountConfig(id, storageType),
                      createGetLocalDatabase(TEST_DIR),
                  );
        mounts.push(mount);
        await mount.init();
        const { containerId, dataDbId } = await provisionDoc(mount);
        await mount.createDatabase(VERSIONED_CONFIG, dataDbId);
        await mount.closeDatabase(dataDbId, { skipFinalSnapshot: true });
        const made = async () => (await listVersions(mount, containerId)).map((version) => version.createdAt.getTime());
        // An edit and the close after it, which makes the automatic version.
        const editAndClose = async (at: number) => {
            setSystemTime(new Date(at));
            await mount.withDatabase(VERSIONED_CONFIG, dataDbId, async (managed) => {
                managed.db.insert(docSchema.items).values({ data: 'edit' }).run();
            });
            await mount.closeDatabase(dataDbId);
        };
        const saveByHand = (at: number) => {
            setSystemTime(new Date(at));
            return saveVersion(mount, containerId);
        };
        return { mount, containerId, made, editAndClose, saveByHand };
    }

    test('an automatic version waits ten minutes after the newest one, and a save by hand never waits', async () => {
        const { mount, containerId, made, editAndClose, saveByHand } = await versionedDoc('gap');
        const minute = (n: number) => NINE_O_CLOCK + n * MINUTE_MS;
        await editAndClose(minute(0));
        await editAndClose(minute(5));
        expect(await made()).toEqual([minute(0)]);

        await saveByHand(minute(6));
        expect(await trySnapshotContainerDataDb(mount, containerId, DEFAULT_RETENTION)).toBe('skipped');
        await editAndClose(minute(16) - 1);
        expect(await made()).toEqual([minute(6), minute(0)]);

        await editAndClose(minute(16));
        expect(await made()).toEqual([minute(16), minute(6), minute(0)]);
    });

    test('every version of a day stays, and later only the newest of each hour, bytes included', async () => {
        const { mount, made, saveByHand } = await versionedDoc('day');
        const times = [0, 1, 2, 3, 4, 5].map((n) => NINE_O_CLOCK + n * 20 * MINUTE_MS);
        const saved = [];
        for (const at of times) saved.push(await saveByHand(at));
        const dayLater = NINE_O_CLOCK + DAY_MS - 1;
        await saveByHand(dayLater);
        expect(await made()).toEqual([dayLater, ...times.toReversed()]);
        const keys = await Promise.all(saved.map((version) => mount.getStorageKey(version.id)));
        await mount.uploadQueue?.drain({ flushNow: true });

        const twoDaysLater = NINE_O_CLOCK + 2 * DAY_MS;
        const deleteMany = spyOn(mount.storage, 'deleteMany');
        await saveByHand(twoDaysLater);
        const [, , lastOfNine, , , lastOfTen] = times;
        expect(await made()).toEqual([twoDaysLater, dayLater, lastOfTen, lastOfNine]);
        const stored = await Promise.all(keys.map((key) => mount.storage.exists(key)));
        expect(stored).toEqual([false, false, true, false, false, true]);
        // A name path can be taken again once its row is gone, so only there each file goes by itself.
        if (storageType !== 'local') expect(deleteMany).toHaveBeenCalledTimes(1);
    });

    test('the new version pushes out no older hour before the next one', async () => {
        const { mount, containerId, made, saveByHand } = await versionedDoc('ranks');
        const hours = Array.from({ length: 24 }, (_, n) => NINE_O_CLOCK - (n + 48) * HOUR_MS);
        const versionsId = await mount.createFolder(containerId, VERSIONS_FOLDER_NAME);
        for (const at of hours)
            await mount.touchFile(versionsId, formatSnapshotTimestamp(new Date(at)), 'application/x-sqlite3');
        await saveByHand(NINE_O_CLOCK);
        expect(await made()).toEqual([NINE_O_CLOCK, ...hours]);
        await saveByHand(NINE_O_CLOCK + HOUR_MS);
        expect(await made()).not.toContain(hours[23]);
    });

    test('a clock that jumped back neither stops automatic versions nor deletes the ones dated ahead', async () => {
        const { made, editAndClose, saveByHand } = await versionedDoc('clock-back');
        const ahead = NINE_O_CLOCK + 3 * HOUR_MS;
        await saveByHand(ahead);
        await editAndClose(NINE_O_CLOCK);
        await editAndClose(NINE_O_CLOCK + 5 * MINUTE_MS);
        await editAndClose(NINE_O_CLOCK + 10 * MINUTE_MS);
        expect(await made()).toEqual([ahead, NINE_O_CLOCK + 10 * MINUTE_MS, NINE_O_CLOCK]);
    });

    test('after Delete history the next close makes a version at once', async () => {
        const { mount, containerId, made, editAndClose } = await versionedDoc('deleted');
        await editAndClose(NINE_O_CLOCK);
        await deleteVersions(mount, containerId);
        await editAndClose(NINE_O_CLOCK + MINUTE_MS);
        expect(await made()).toEqual([NINE_O_CLOCK + MINUTE_MS]);
    });
});
