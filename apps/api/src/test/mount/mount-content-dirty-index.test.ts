import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { SQLiteBunSession } from 'drizzle-orm/bun-sqlite';
import { openLocalDatabase } from '../../lib/core/managed-database';
import { getHome } from '../../lib/home';
import { MOUNT_DB_CONFIG } from '../../lib/mount/db-config';
import { earliestPendingReindexAt, getContentDirtyPaths } from '../../lib/mount/search-index';
import { readRows, schemaVersionAt, writeDatabaseAt } from '../db-test-helpers';
import { createTestUser, getTestContext } from '../setup';
import { TEST_DATA_DIR } from '../test-env';

const INDEX = 'idx_paths_content_dirty';

describe('the dirty rows of the content reindex', () => {
    beforeAll(getTestContext);

    test('both reads of the work list go through the partial index', async () => {
        const user = await createTestUser('content-dirty-index@test.eigen.is', 'testpassword123', 'Dirty Index');
        const [mount] = (await getHome(user.id)).drive.getMounts();
        const spy = spyOn(SQLiteBunSession.prototype, 'prepareQuery');
        let seen: string[];
        try {
            getContentDirtyPaths(mount, 120, 10);
            earliestPendingReindexAt(mount, 120);
            seen = spy.mock.calls.map(([query]) => query.sql);
        } finally {
            spy.mockRestore();
        }

        const plans = seen
            .filter((query) => query.includes('contentDirty = 1'))
            .map((query) =>
                mount.db
                    .all<{ detail: string }>(sql.raw(`EXPLAIN QUERY PLAN ${query}`))
                    .map((row) => row.detail)
                    .join(),
            );
        expect(plans).toHaveLength(2);
        for (const plan of plans) expect(plan).toContain(INDEX);
    });

    test('a drive at v12 gets the index when it opens, its rows untouched', async () => {
        const filePath = join(TEST_DATA_DIR, 'mount-content-dirty-index', 'metadata.db');
        writeDatabaseAt(MOUNT_DB_CONFIG, 12, filePath, (db) => {
            db.run(
                `INSERT INTO paths (id, name, type, ownerId, mimeType) VALUES ('root', 'Drive', 'folder', 'o', 'x')`,
            );
            db.run(
                `INSERT INTO paths (id, name, type, parentId, ownerId, mimeType, contentDirty) VALUES ('notes', 'notes.txt', 'file', 'root', 'o', 'text/plain', 1)`,
            );
        });

        await (await openLocalDatabase(MOUNT_DB_CONFIG, filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(15);
        expect(readRows(filePath, `SELECT name FROM sqlite_master WHERE name = '${INDEX}'`)).toEqual([{ name: INDEX }]);
        expect(readRows(filePath, `SELECT id, contentDirty FROM paths ORDER BY id`)).toEqual([
            { id: 'notes', contentDirty: 1 },
            { id: 'root', contentDirty: 0 },
        ]);
    });
});
