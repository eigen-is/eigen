import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { COLLAB_DB_CONFIG } from '../../lib/collab/db-config';
import { openLocalDatabase } from '../../lib/core/managed-database';
import { readRows, schemaVersionAt, writeDatabaseAt } from '../db-test-helpers';
import { TEST_DATA_DIR } from '../test-env';

const DIR = join(TEST_DATA_DIR, 'doc-format-migration');
mkdirSync(DIR, { recursive: true });

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

describe("a collab document's data.db v2, the content format stamp", () => {
    test('a document from before 0.5.0 is stamped with format 1 and keeps its content', async () => {
        const filePath = join(DIR, 'old.db');
        writeDatabaseAt(COLLAB_DB_CONFIG, 1, filePath, (db) => {
            db.run(`INSERT INTO doc_updates (updateData) VALUES (x'0102')`);
            db.run(`INSERT INTO doc_snapshots (stateData, lastUpdateId) VALUES (x'03', 0)`);
        });

        await (await openLocalDatabase(COLLAB_DB_CONFIG, filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(2);
        expect(readRows(filePath, 'SELECT id, version FROM doc_format')).toEqual([{ id: 1, version: 1 }]);
        expect(readRows(filePath, 'SELECT hex(updateData) AS bytes FROM doc_updates')).toEqual([{ bytes: '0102' }]);
        expect(readRows(filePath, 'SELECT hex(stateData) AS bytes FROM doc_snapshots')).toEqual([{ bytes: '03' }]);
    });

    test('a new document is stamped with format 1', async () => {
        const filePath = join(DIR, 'new.db');

        await (await openLocalDatabase(COLLAB_DB_CONFIG, filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(2);
        expect(readRows(filePath, 'SELECT id, version FROM doc_format')).toEqual([{ id: 1, version: 1 }]);
    });

    test('the stamp holds one row, like the schema version', async () => {
        const filePath = join(DIR, 'one-row.db');
        await (await openLocalDatabase(COLLAB_DB_CONFIG, filePath)).close();

        const db = new Database(filePath);
        try {
            expect(() => db.run('INSERT INTO doc_format (id, version) VALUES (2, 1)')).toThrow(/CHECK/);
        } finally {
            db.close();
        }
    });
});
