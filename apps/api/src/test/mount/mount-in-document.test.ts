import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CONTAINER_CHAT_FOLDER, CONTAINER_MEDIA_FOLDER } from '@workspace/lib/constants/container';
import { DRIVE_MIME_CHAT, EIGEN_DOC_TYPES } from '@workspace/lib/types/drive';
import { sql } from 'drizzle-orm';
import type { DatabaseConfig, SchemaType } from '../../lib/core';
import { ManagedDatabase, openLocalDatabase } from '../../lib/core';
import { MOUNT_DB_CONFIG } from '../../lib/mount/db-config';
import { Mount } from '../../lib/mount/mount';
import { readRows, schemaVersionAt, writeDatabaseAt } from '../db-test-helpers';
import { createTestMountConfig, seedFile } from '../mount-test-helpers';
import { TEST_DATA_DIR } from '../setup';

const DIR = join(TEST_DATA_DIR, 'mount-in-document');
mkdirSync(DIR, { recursive: true });

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

const config = createTestMountConfig('in-document');
const SQLITE = 'application/x-sqlite3';
const PDF = 'application/pdf';

// How the lists and search left out the insides of documents before the flag: by a walk down from every live document.
const DOCUMENT_PARTS = `
    WITH RECURSIVE doc_tree AS (
        SELECT id FROM paths
        WHERE type IN (${EIGEN_DOC_TYPES.map((t) => `'${t}'`).join(', ')}) AND trashedAt IS NULL
        UNION ALL
        SELECT child.id FROM paths child INNER JOIN doc_tree dt ON child.parentId = dt.id
    )
    SELECT id FROM doc_tree
`;

async function openMount(): Promise<{ mount: Mount; close: () => Promise<void> }> {
    const opened: ManagedDatabase<SchemaType>[] = [];
    const getLocalDatabase = async <S extends SchemaType>(dbConfig: DatabaseConfig<S>, relativePath: string) => {
        const db = new ManagedDatabase(dbConfig, join(DIR, relativePath));
        await db.open(0);
        opened.push(db);
        return db;
    };
    const mount = await Mount.open('in-document-owner', DIR, config, getLocalDatabase);
    await mount.init();
    return {
        mount,
        close: async () => {
            await mount.closeAllDatabases();
            for (const db of opened) await db.close();
        },
    };
}

function flags(mount: Mount): Map<string, boolean> {
    const rows = mount.db.all<{ id: string; inDocument: number }>(sql`SELECT id, inDocument FROM paths`);
    return new Map(rows.map((row) => [row.id, row.inDocument === 1]));
}

function sorted(ids: readonly string[]): string[] {
    return [...ids].sort();
}

describe('the paths inside a document', () => {
    let mount: Mount;
    let close: () => Promise<void>;
    // Every path of the fixture by name, and the ones inside a document.
    const ids = new Map<string, string>();
    const inside = new Set<string>();
    const id = (key: string): string => {
        const found = ids.get(key);
        if (found === undefined) throw new Error(`No path ${key} in the fixture`);
        return found;
    };

    beforeAll(async () => {
        ({ mount, close } = await openMount());
        const root = (await mount.getRootFolder()).id;
        const file = async (key: string, parentId: string, name: string, mimeType: string) => {
            ids.set(key, await seedFile(mount, parentId, name, mimeType, 3, Buffer.from('abc')));
            return id(key);
        };
        const folder = async (
            key: string,
            parentId: string,
            name: string,
            type: (typeof EIGEN_DOC_TYPES)[number] | 'folder' = 'folder',
        ) => {
            ids.set(key, await mount.createFolder(parentId, name, type));
            return id(key);
        };

        const docs = await folder('docs', root, 'Docs');
        await file('outsidePdf', docs, 'zorblax report.pdf', PDF);
        const deep = await folder('deep', await folder('nested', docs, 'Nested'), 'Deep');
        await file('deepPdf', deep, 'zorblax deep.pdf', PDF);
        await file('photo', deep, 'zorblax photo.png', 'image/png');

        const plan = await folder('plan', docs, 'zorblax plan.eigendoc', 'doc');
        await file('planData', plan, 'data.db', SQLITE);
        const media = await folder('planMedia', plan, CONTAINER_MEDIA_FOLDER);
        await file('planScan', media, 'zorblax scan.pdf', PDF);
        await file('planImage', media, 'zorblax image.png', 'image/png');
        const chat = await folder('planChat', plan, CONTAINER_CHAT_FOLDER);
        const thread = await folder('thread', chat, 'zorblax thread.eigenchat', 'chat');
        await file('threadData', thread, 'data.db', SQLITE);
        const threadMedia = await folder('threadMedia', thread, CONTAINER_MEDIA_FOLDER);
        await file('threadPdf', threadMedia, 'zorblax attachment.pdf', PDF);
        const versions = await folder('versions', plan, 'versions');
        await file('version', versions, 'zorblax 2026.db', SQLITE);
        for (const key of ['planData', 'planMedia', 'planScan', 'planImage', 'planChat', 'thread', 'threadData']) {
            inside.add(id(key));
        }
        for (const key of ['threadMedia', 'threadPdf', 'versions', 'version']) inside.add(id(key));

        const talk = await folder('talk', await folder('chats', root, 'Chat rooms'), 'zorblax talk.eigenchat', 'chat');
        await file('talkPdf', await folder('talkMedia', talk, CONTAINER_MEDIA_FOLDER), 'zorblax talk.pdf', PDF);
        inside.add(id('talkMedia'));
        inside.add(id('talkPdf'));

        const old = await folder('old', docs, 'zorblax old.eigensheets', 'sheets');
        await file('oldPdf', await folder('oldMedia', old, CONTAINER_MEDIA_FOLDER), 'zorblax old.pdf', PDF);
        inside.add(id('oldMedia'));
        inside.add(id('oldPdf'));
        await mount.trashPath(old);
        await mount.trashPath(await file('trashedPdf', root, 'zorblax trashed.pdf', PDF));
    });

    afterAll(async () => close());

    test('a new path is inside a document when its parent is a document or is inside one', () => {
        const flagged = flags(mount);
        for (const [key, pathId] of ids) {
            expect({ key, inside: flagged.get(pathId) }).toEqual({ key, inside: inside.has(pathId) });
        }
    });

    test('the lists of one type answer what the walk down from every document answered', async () => {
        for (const prefix of [PDF, 'application/', 'image/', DRIVE_MIME_CHAT, 'folder', '']) {
            const old = mount.db.all<{ id: string }>(
                sql`SELECT id FROM paths WHERE mimeType LIKE ${`${prefix}%`} AND trashedAt IS NULL AND parentId NOT IN (${sql.raw(DOCUMENT_PARTS)})`,
            );
            const listed = (await mount.getPathsByMimeType(prefix)).map((path) => path.id);
            expect({ prefix, ids: sorted(listed) }).toEqual({ prefix, ids: sorted(old.map((row) => row.id)) });
        }
        expect(sorted((await mount.getPathsByMimeType(PDF)).map((path) => path.id))).toEqual(
            sorted([id('outsidePdf'), id('deepPdf')]),
        );
    });

    test('search answers what the walk down from every document answered', () => {
        const old = mount.db.all<{ id: string }>(sql`
            SELECT p.id AS id FROM paths_fts JOIN paths p ON p.rowid = paths_fts.rowid
            WHERE paths_fts MATCH 'zorblax' AND p.trashedAt IS NULL AND p.parentId IS NOT NULL
              AND p.parentId NOT IN (${sql.raw(DOCUMENT_PARTS)})
        `);
        const found = mount.searchPaths({ q: 'zorblax', limit: 100 }).map((path) => path.id);
        expect(sorted(found)).toEqual(sorted(old.map((row) => row.id)));
        expect(sorted(found)).toEqual(sorted([id('outsidePdf'), id('deepPdf'), id('photo'), id('plan'), id('talk')]));
    });

    test('a list of one type reads a range of the index on the type', async () => {
        const spy = spyOn(Database.prototype, 'prepare');
        let seen: string[];
        try {
            await mount.getPathsByMimeType(PDF);
            seen = spy.mock.calls.map(([query]) => query);
        } finally {
            spy.mockRestore();
        }
        const plans = seen
            .filter((query) => query.includes('mimeType'))
            .map((query) =>
                mount.db
                    .all<{ detail: string }>(sql.raw(`EXPLAIN QUERY PLAN ${query}`))
                    .map((row) => row.detail)
                    .join(),
            );
        expect(plans).toHaveLength(1);
        expect(plans[0]).toContain('idx_paths_mimeType (mimeType>? AND mimeType<?)');
    });

    test('a part that leaves its document, with what is below it, is no longer inside one', async () => {
        const root = (await mount.getRootFolder()).id;
        await mount.updatePath(id('thread'), { parentId: id('docs') });
        let flagged = flags(mount);
        expect(flagged.get(id('thread'))).toBe(false);
        expect(flagged.get(id('threadMedia'))).toBe(true);
        expect(flagged.get(id('threadPdf'))).toBe(true);

        await mount.updatePath(id('planMedia'), { parentId: root });
        flagged = flags(mount);
        expect(flagged.get(id('planMedia'))).toBe(false);
        expect(flagged.get(id('planScan'))).toBe(false);

        await mount.updatePath(id('planMedia'), { parentId: id('plan') });
        flagged = flags(mount);
        expect(flagged.get(id('planMedia'))).toBe(true);
        expect(flagged.get(id('planScan'))).toBe(true);
    });

    test('a part trashed on its own is back inside its document once restored there', async () => {
        await mount.trashPath(id('planImage'));
        expect(flags(mount).get(id('planImage'))).toBe(false);
        await mount.restorePath(id('planImage'));
        expect((await mount.getActivePath(id('planImage'))).parentId).toBe(id('planMedia'));
        expect(flags(mount).get(id('planImage'))).toBe(true);
    });

    test('a part trashed on its own and restored once its document is in the trash lands in the root as a path of its own', async () => {
        await mount.trashPath(id('version'));
        await mount.trashPath(id('plan'));
        await mount.restorePath(id('version'));
        const restored = await mount.getActivePath(id('version'));
        expect(restored.parentId).toBe((await mount.getRootFolder()).id);
        expect(flags(mount).get(id('version'))).toBe(false);
        expect((await mount.getPathsByMimeType(SQLITE)).map((path) => path.id)).toContain(id('version'));
    });
});

describe('a drive at v14', () => {
    test('marks every path below a document when it opens, at every depth, trashed ones too', async () => {
        const filePath = join(DIR, 'v14', 'metadata.db');
        writeDatabaseAt(MOUNT_DB_CONFIG, 14, filePath, (db) => {
            const add = db.prepare(
                `INSERT INTO paths (id, name, type, parentId, ownerId, mimeType, trashedAt) VALUES (?, ?, ?, ?, 'o', ?, ?)`,
            );
            const rows: [string, string, string | null, string, number | null][] = [
                ['root', 'folder', null, 'folder', null],
                ['docs', 'folder', 'root', 'folder', null],
                ['report', 'file', 'docs', PDF, null],
                ['doc', 'doc', 'docs', 'application/eigendoc', null],
                ['data', 'file', 'doc', SQLITE, null],
                ['media', 'folder', 'doc', 'folder', null],
                ['scan', 'file', 'media', PDF, null],
                ['chat', 'folder', 'doc', 'folder', null],
                ['thread', 'chat', 'chat', DRIVE_MIME_CHAT, null],
                ['threadMedia', 'folder', 'thread', 'folder', null],
                ['attachment', 'file', 'threadMedia', PDF, null],
                ['sheet', 'sheets', 'root', 'application/eigensheets', 1],
                ['sheetData', 'file', 'sheet', SQLITE, 1],
                ['lonePart', 'file', 'root', SQLITE, 1],
            ];
            for (const [id, type, parentId, mimeType, trashedAt] of rows) {
                add.run(id, id, type, parentId, mimeType, trashedAt);
            }
            add.finalize();
        });

        await (await openLocalDatabase(MOUNT_DB_CONFIG, filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(15);
        const inside = readRows<{ id: string }>(filePath, `SELECT id FROM paths WHERE inDocument = 1 ORDER BY id`);
        expect(inside.map((row) => row.id)).toEqual(
            sorted(['data', 'media', 'scan', 'chat', 'thread', 'threadMedia', 'attachment', 'sheetData']),
        );
        expect(readRows(filePath, `SELECT COUNT(*) AS n FROM paths`)).toEqual([{ n: 14 }]);
    });
});
