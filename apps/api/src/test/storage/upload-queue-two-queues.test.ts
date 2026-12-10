import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { DatabaseConfig } from '../../lib/core';
import type { Mount } from '../../lib/mount/mount';
import {
    createFaultMount,
    createGetLocalDatabase,
    createS3MountConfig,
    openFaultMount,
    pendingUploadCount,
    provisionDoc,
    waitFor,
} from '../fault-storage-helpers';

const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-upload-queue-two-queues-${Date.now()}`);
const OWNER_ID = 'test-owner-id';

const docSchema = {
    items: sqliteTable('items', { id: integer('id').primaryKey(), data: text('data') }),
};
const docConfig: DatabaseConfig<typeof docSchema> = {
    name: 'uq-two-queues-doc',
    currentVersion: 1,
    schema: docSchema,
    synchronous: 'NORMAL',
    migrations: [{ version: 1, up: (db) => db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, data TEXT)') }],
};

const mounts: Mount[] = [];

beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
afterEach(async () => {
    for (const mount of mounts) await mount.closeAllDatabases().catch(() => {});
    mounts.length = 0;
});
afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

// Two Homes for one owner drain one mount's pending uploads, as a home built again during a shutdown flush did.
test('a second queue acking a row the first already acked keeps the object', async () => {
    const first = await createFaultMount(OWNER_ID, TEST_DIR, 'shared');
    mounts.push(first.mount);
    await first.mount.init();
    const { dataDbId } = await provisionDoc(first.mount);
    const managed = await first.mount.createDatabase(docConfig, dataDbId);
    await first.mount.uploadQueue?.drain({ flushNow: true });
    const key = await first.mount.getStorageKey(dataDbId);

    // The first queue's PUT of the closing document waits on the wire.
    first.fault.parkWrites = true;
    managed.db.insert(docSchema.items).values({ id: 1, data: 'kept' }).run();
    await first.mount.closeDatabase(dataDbId);
    const firstPut = await first.fault.waitForParked((write) => write.key === key);

    // A second mount on the same metadata.db, staging folder and bucket: its reconcile PUTs the same row.
    const second = {
        mount: await openFaultMount(
            OWNER_ID,
            TEST_DIR,
            createS3MountConfig('shared'),
            createGetLocalDatabase(TEST_DIR),
            {
                storage: first.fault,
            },
        ),
    };
    mounts.push(second.mount);
    await second.mount.init();
    const secondPut = await first.fault.waitForParked((write) => write.key === key && write !== firstPut);

    await firstPut.land();
    await waitFor(() => pendingUploadCount(first.mount) === 0);
    await secondPut.land();
    await second.mount.uploadQueue?.drain();
    await Bun.sleep(50);

    expect(await first.mount.getPath(dataDbId)).not.toBeNull();
    expect(await first.fault.inner.exists(key)).toBe(true);
});
