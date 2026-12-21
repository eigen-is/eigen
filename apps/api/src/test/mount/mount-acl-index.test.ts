import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { SQLiteBunSession } from 'drizzle-orm/bun-sqlite';
import { openLocalDatabase } from '../../lib/core/managed-database';
import { getHome } from '../../lib/home';
import { MOUNT_DB_CONFIG } from '../../lib/mount/db-config';
import { readRows, schemaVersionAt, writeDatabaseAt } from '../db-test-helpers';
import { createTestUser, getTestContext } from '../setup';
import { TEST_DATA_DIR } from '../test-env';

const INDEX = 'idx_paths_acl';

describe('the shared rows of a mount', () => {
    beforeAll(getTestContext);

    test('the read of the shared rows goes through the partial index', async () => {
        const user = await createTestUser('acl-index@test.eigen.is', 'testpassword123', 'Acl Index');
        const [mount] = (await getHome(user.id)).drive.getMounts();
        const spy = spyOn(SQLiteBunSession.prototype, 'prepareQuery');
        let seen: string[];
        try {
            await mount.getPathsWithACL((await mount.getRootFolder()).id);
            seen = spy.mock.calls.map(([query]) => query.sql);
        } finally {
            spy.mockRestore();
        }

        const plans = seen
            .filter((query) => query.includes('json_array_length'))
            .map((query) =>
                mount.db
                    .all<{ detail: string }>(sql.raw(`EXPLAIN QUERY PLAN ${query}`))
                    .map((row) => row.detail)
                    .join(),
            );
        expect(plans).toHaveLength(1);
        expect(plans[0]).toContain(INDEX);
    });

    test('a drive at v13 gets the index when it opens, its rows untouched', async () => {
        const filePath = join(TEST_DATA_DIR, 'mount-acl-index', 'metadata.db');
        writeDatabaseAt(MOUNT_DB_CONFIG, 13, filePath, (db) => {
            db.run(
                `INSERT INTO paths (id, name, type, ownerId, mimeType) VALUES ('root', 'Drive', 'folder', 'o', 'x')`,
            );
            db.run(
                `INSERT INTO paths (id, name, type, parentId, ownerId, mimeType, acl) VALUES ('notes', 'notes.txt', 'file', 'root', 'o', 'text/plain', '[{"id":"u","read":true,"write":false}]')`,
            );
        });

        await (await openLocalDatabase(MOUNT_DB_CONFIG, filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(16);
        expect(readRows(filePath, `SELECT name FROM sqlite_master WHERE name = '${INDEX}'`)).toEqual([{ name: INDEX }]);
        expect(readRows(filePath, `SELECT id, acl FROM paths ORDER BY id`)).toEqual([
            { id: 'notes', acl: '[{"id":"u","read":true,"write":false}]' },
            { id: 'root', acl: null },
        ]);
    });
});
