import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseConfig, SchemaType } from '../../lib/core';
import { ManagedDatabase } from '../../lib/core';
import { Mount } from '../../lib/mount/mount';
import { readRows, schemaVersionAt } from '../db-test-helpers';
import { createTestMountConfig, seedFile } from '../mount-test-helpers';
import { TEST_DATA_DIR } from '../test-env';

const DIR = join(TEST_DATA_DIR, 'mount-folder-size-reset');
mkdirSync(DIR, { recursive: true });

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

const config = createTestMountConfig('size-reset');
const metadataPath = join(DIR, 'mounts', config.id, 'metadata.db');

// A mount whose metadata.db the test can close, so the file can be put back to v12.
async function openMount(): Promise<{ mount: Mount; close: () => Promise<void> }> {
    const opened: ManagedDatabase<SchemaType>[] = [];
    const getLocalDatabase = async <S extends SchemaType>(dbConfig: DatabaseConfig<S>, relativePath: string) => {
        const db = new ManagedDatabase(dbConfig, join(DIR, relativePath));
        await db.open(0);
        opened.push(db);
        return db;
    };
    const mount = await Mount.open('size-reset-owner', DIR, config, getLocalDatabase);
    await mount.init();
    return {
        mount,
        close: async () => {
            await mount.closeAllDatabases();
            for (const db of opened) await db.close();
        },
    };
}

describe('the folder sizes an older build cached', () => {
    test('a drive at v12 drops every cached folder size when it opens, and the next read counts it again', async () => {
        const first = await openMount();
        const rootId = (await first.mount.getRootFolder()).id;
        const folderId = await first.mount.createFolder(rootId, 'Docs');
        await seedFile(first.mount, folderId, 'notes.txt', 'text/plain', 5, Buffer.from('notes'));
        await first.close();

        const old = new Database(metadataPath, { readwrite: true, create: false });
        try {
            old.exec(`
                ALTER TABLE paths DROP COLUMN visibilityExpiresAt;
                DROP TABLE pending_moves;
                DROP INDEX idx_paths_content_dirty;
                DROP INDEX idx_paths_acl;
                ALTER TABLE paths DROP COLUMN inDocument;
                UPDATE paths SET size = 999 WHERE type != 'file';
                UPDATE __schema_version SET version = 12;
            `);
        } finally {
            old.close();
        }

        const second = await openMount();
        try {
            expect(schemaVersionAt(metadataPath)).toBe(16);
            expect(readRows(metadataPath, `SELECT size FROM paths WHERE type != 'file'`)).toEqual([
                { size: null },
                { size: null },
            ]);
            expect((await second.mount.getPath(folderId))?.size).toBe(5);
        } finally {
            await second.close();
        }
    });
});
