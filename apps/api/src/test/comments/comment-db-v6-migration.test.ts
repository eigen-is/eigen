import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { COMMENT_INDEX_DB_CONFIG } from '../../lib/chat/comment-db-config';
import { ManagedDatabase } from '../../lib/core/managed-database';

const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-comment-v6-${crypto.randomUUID()}`);
let counter = 0;
const nextDbPath = () => join(TEST_DIR, `comments-${counter++}.db`);

beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

type Opened = ManagedDatabase<typeof COMMENT_INDEX_DB_CONFIG.schema>;

function versionOf(mdb: Opened): number | undefined {
    return mdb.db.all<{ version: number }>(sql`SELECT version FROM __schema_version WHERE id = 1`)[0]?.version;
}

function columnsOf(mdb: Opened): string[] {
    return mdb.db.all<{ name: string }>(sql`PRAGMA table_info(comments)`).map((c) => c.name);
}

function tablesOf(mdb: Opened): string[] {
    return mdb.db.all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table'`).map((t) => t.name);
}

// A comments.db as a build from before 0.5.0 left it: every migration up to v5 run, and addresses in its rows.
function writeV5(path: string): void {
    const raw = new Database(path, { create: true });
    for (const migration of COMMENT_INDEX_DB_CONFIG.migrations) {
        if (migration.version <= 5) migration.up(raw);
    }
    raw.exec(`INSERT INTO comments (chatName, status, resolvedBy, lastAuthorEmail, createdBy, recentText, assignee, title)
              VALUES ('card.eigenchat', 'resolved', 'anna@acme.com', 'jan@other.org', 'anna@acme.com', 'ship the stage', 'anna@acme.com', 'Stage');
              INSERT INTO comment_mentions (chatName, email) VALUES ('card.eigenchat', 'jan@other.org');
              CREATE TABLE __schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL DEFAULT 0);
              INSERT INTO __schema_version (id, version) VALUES (1, 5);`);
    raw.close();
}

describe('comment-db v6 migration', () => {
    test('a v5 file opens with no accounts, reaches v6 and keeps its addresses', async () => {
        const path = nextDbPath();
        writeV5(path);

        const mdb = new ManagedDatabase(COMMENT_INDEX_DB_CONFIG, path, {}, true);
        await mdb.open(0);

        expect(versionOf(mdb)).toBe(6);
        expect(columnsOf(mdb)).toContain('lastAuthor');
        expect(columnsOf(mdb)).not.toContain('lastAuthorEmail');
        expect(columnsOf(mdb)).not.toContain('createdBy');
        expect(tablesOf(mdb)).not.toContain('comment_mentions');
        expect(mdb.db.all(sql`SELECT chatName, status, resolvedBy, lastAuthor, assignee, title FROM comments`)).toEqual(
            [
                {
                    chatName: 'card.eigenchat',
                    status: 'resolved',
                    resolvedBy: 'anna@acme.com',
                    lastAuthor: 'jan@other.org',
                    assignee: 'anna@acme.com',
                    title: 'Stage',
                },
            ],
        );
        // The search text and its index stay, so the thread is still found.
        expect(
            mdb.db.all(sql`SELECT c.chatName FROM comments_fts JOIN comments c ON c.rowid = comments_fts.rowid
                           WHERE comments_fts MATCH 'stage'`),
        ).toEqual([{ chatName: 'card.eigenchat' }]);

        await mdb.close();
    });

    test('a new file reaches v6 with lastAuthor, no createdBy and no comment_mentions', async () => {
        const mdb = new ManagedDatabase(COMMENT_INDEX_DB_CONFIG, nextDbPath());
        await mdb.open(0);

        expect(versionOf(mdb)).toBe(6);
        expect(columnsOf(mdb)).toContain('lastAuthor');
        expect(columnsOf(mdb)).not.toContain('lastAuthorEmail');
        expect(columnsOf(mdb)).not.toContain('createdBy');
        expect(tablesOf(mdb)).not.toContain('comment_mentions');

        await mdb.close();
    });
});
