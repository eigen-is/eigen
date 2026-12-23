import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PATHS } from '../../lib/config/paths';
import { ManagedDatabase } from '../../lib/core';
import { getHome } from '../../lib/home';
import { MAIL_DB_CONFIG } from '../../lib/mail/db-config';
import { MailDB, readMailIndexSize } from '../../lib/mail/maildb';
import * as schema from '../../lib/mail/schema';
import { configAt } from '../db-test-helpers';
import { ensureServer, freshUser } from '../setup';
import { TEST_DATA_DIR } from '../test-env';

const TEST_DIR = join(TEST_DATA_DIR, 'mail-schema');

// A WAL database its owner is not holding open has no -shm beside it, and a read-only open of one
// fails outright. Read-write on purpose; only ever used for SELECTs and the v4 seed.
function openRaw(dbPath: string): Database {
    return new Database(dbPath, { readwrite: true, create: false });
}

function tableNames(dbPath: string): string[] {
    const raw = openRaw(dbPath);
    try {
        return raw
            .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
            .all()
            .map((row) => row.name);
    } finally {
        raw.close();
    }
}

beforeAll(async () => {
    await ensureServer();
    mkdirSync(TEST_DIR, { recursive: true });
});
afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

describe('mail.db schema', () => {
    test('a fresh home gets no label tables', async () => {
        const user = await freshUser('Mail Schema');
        const home = await getHome(user.id);

        const names = tableNames(join(home.homeDir, PATHS.MAIL.DB));
        expect(names).toContain('emails');
        expect(names).not.toContain('email_labels');
        expect(names).not.toContain('emails_to_labels');
    });

    test('a v4 home drops its label tables and keeps every message row', async () => {
        const dbPath = join(TEST_DIR, 'mail-v4.db');
        // v1 creates `email_labels` + `emails_to_labels`.
        const v4 = new ManagedDatabase(configAt(MAIL_DB_CONFIG, 4), dbPath, {});
        await v4.open(0);
        await v4.close({ skipFinalSnapshot: true });

        // Populated tables: the drop order has to clear the child before the parent, or the
        // implicit DELETE behind DROP TABLE trips the foreign key (pragma foreign_keys is ON).
        const seed = openRaw(dbPath);
        seed.run(
            `INSERT INTO emails (id, filename, subject, fromShort, textShort, size, date, mailbox)
             VALUES ('keep-me', '1700000000.keep:2,S', 'Survives the drop', 'Sender', 'body', 42, 1609459200, '')`,
        );
        seed.run("INSERT INTO email_labels (id, name, color) VALUES ('label-1', 'Work', '#ff0000')");
        seed.run("INSERT INTO emails_to_labels (emailId, labelId) VALUES ('keep-me', 'label-1')");
        seed.close();
        expect(tableNames(dbPath)).toContain('email_labels');

        const v5 = new ManagedDatabase(MAIL_DB_CONFIG, dbPath, {}, true);
        await v5.open(0);
        const rows = v5.db.select().from(schema.emails).all();
        expect(rows.map((row) => row.subject)).toEqual(['Survives the drop']);
        expect(rows[0].size).toBe(42);
        await v5.close({ skipFinalSnapshot: true });

        const names = tableNames(dbPath);
        expect(names).toContain('emails');
        expect(names).not.toContain('email_labels');
        expect(names).not.toContain('emails_to_labels');
    });

    test('a v5 home names its inbox INBOX and keeps every other mailbox', async () => {
        const dbPath = join(TEST_DIR, 'mail-v5.db');
        const v5 = new ManagedDatabase(configAt(MAIL_DB_CONFIG, 5), dbPath, {});
        await v5.open(0);
        await v5.close({ skipFinalSnapshot: true });

        const seed = openRaw(dbPath);
        seed.run(
            `INSERT INTO emails (id, filename, subject, fromShort, textShort, date, mailbox)
             VALUES ('in', 'in:2,S', 'In', 'A', 'a', 0, ''), ('out', 'out:2,S', 'Out', 'B', 'b', 0, 'Sent')`,
        );
        seed.close();

        const v6 = new ManagedDatabase(MAIL_DB_CONFIG, dbPath, {}, true);
        await v6.open(0);
        const rows = v6.db.select({ id: schema.emails.id, mailbox: schema.emails.mailbox }).from(schema.emails).all();
        expect(rows.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
            { id: 'in', mailbox: 'INBOX' },
            { id: 'out', mailbox: 'Sent' },
        ]);
        await v6.close({ skipFinalSnapshot: true });

        // The update trigger the migration lifted is back: a later edit still reaches the search index.
        const raw = openRaw(dbPath);
        try {
            raw.run("UPDATE emails SET subject = 'Renamed' WHERE id = 'in'");
            const hits = raw.query<{ id: string }, []>(
                "SELECT e.id FROM emails_fts JOIN emails e ON e.rowid = emails_fts.rowid WHERE emails_fts MATCH 'renamed'",
            );
            expect(hits.all()).toEqual([{ id: 'in' }]);
        } finally {
            raw.close();
        }
    });

    test('a v6 home gives every row a received time of 0 and pages on the new index alone', async () => {
        const dbPath = join(TEST_DIR, 'mail-v6.db');
        const v6 = new ManagedDatabase(configAt(MAIL_DB_CONFIG, 6), dbPath, {});
        await v6.open(0);
        await v6.close({ skipFinalSnapshot: true });

        const seed = openRaw(dbPath);
        seed.run(
            `INSERT INTO emails (id, filename, subject, fromShort, textShort, date, mailbox)
             VALUES ('old', 'old:2,S', 'Old', 'A', 'a', 1609459200, 'INBOX')`,
        );
        seed.close();

        const v7 = new ManagedDatabase(MAIL_DB_CONFIG, dbPath, {}, true);
        await v7.open(0);
        const rows = v7.db.select().from(schema.emails).all();
        expect(rows.map((row) => [row.id, row.receivedAt.getTime()])).toEqual([['old', 0]]);
        await v7.close({ skipFinalSnapshot: true });

        const raw = openRaw(dbPath);
        try {
            const indexes = raw
                .query<{ name: string }, []>(
                    "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'emails'",
                )
                .all()
                .map((row) => row.name);
            expect(indexes).toContain('idx_emails_mailbox_receivedAt');
            expect(indexes).not.toContain('idx_emails_mailbox_date');
            expect(indexes).not.toContain('idx_emails_date');
        } finally {
            raw.close();
        }
    });

    test('a v7 home gets the size and sync indexes and loses the bare mailbox one, its rows untouched', async () => {
        const dbPath = join(TEST_DIR, 'mail-v7.db');
        const v7 = new ManagedDatabase(configAt(MAIL_DB_CONFIG, 7), dbPath, {});
        await v7.open(0);
        await v7.close({ skipFinalSnapshot: true });

        const seed = openRaw(dbPath);
        seed.run(
            `INSERT INTO emails (id, filename, subject, fromShort, textShort, size, date, mailbox)
             VALUES ('kept', 'kept:2,S', 'Kept', 'A', 'a', 42, 0, 'INBOX')`,
        );
        seed.close();

        const v8 = new ManagedDatabase(MAIL_DB_CONFIG, dbPath, {}, true);
        await v8.open(0);
        expect(v8.db.select({ id: schema.emails.id, size: schema.emails.size }).from(schema.emails).all()).toEqual([
            { id: 'kept', size: 42 },
        ]);
        await v8.close({ skipFinalSnapshot: true });

        const raw = openRaw(dbPath);
        try {
            const names = raw
                .query<{ name: string }, []>(
                    "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_emails_%' ORDER BY name",
                )
                .all()
                .map((row) => row.name);
            expect(names).toEqual([
                'idx_emails_mailbox_isRead',
                'idx_emails_mailbox_receivedAt',
                'idx_emails_reconcile',
                'idx_emails_size',
            ]);
        } finally {
            raw.close();
        }
    });
});

// A read that leaves its index scans every row's body again, so the plans are pinned.
describe('mail.db query plans', () => {
    function planOf(dbPath: string, query: string): string {
        const raw = openRaw(dbPath);
        try {
            return raw
                .query<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${query}`)
                .all()
                .map((row) => row.detail)
                .join();
        } finally {
            raw.close();
        }
    }

    function queriesOf(method: 'prepare' | 'query', run: () => unknown): string[] {
        const spy = spyOn(Database.prototype, method);
        try {
            run();
            return spy.mock.calls.map(([query]) => query);
        } finally {
            spy.mockRestore();
        }
    }

    test('the mail size sums the size index alone', async () => {
        const user = await freshUser('Plan');
        const dbPath = join((await getHome(user.id)).homeDir, PATHS.MAIL.DB);

        const sums = queriesOf('query', () => readMailIndexSize(dbPath)).filter((query) => query.includes('SUM('));

        expect(sums).toHaveLength(1);
        expect(planOf(dbPath, sums[0])).toBe('SCAN emails USING COVERING INDEX idx_emails_size');
    });

    test('the folder sync reads its rows from the sync index alone', async () => {
        const user = await freshUser('Plan');
        const home = await getHome(user.id);
        const mailDb = new MailDB(home);
        await mailDb.init();

        const reads = queriesOf('prepare', () => mailDb.listReconcileRows('INBOX'));

        expect(reads).toHaveLength(1);
        expect(planOf(join(home.homeDir, PATHS.MAIL.DB), reads[0])).toBe(
            'SEARCH emails USING COVERING INDEX idx_emails_reconcile (mailbox=?)',
        );
    });

    test('a search looks its words up once, whatever else narrows it', async () => {
        const user = await freshUser('Plan');
        const home = await getHome(user.id);
        const mailDb = new MailDB(home);
        await mailDb.init();
        const since = new Date(0);

        const reads = queriesOf('prepare', () =>
            mailDb.searchMail({ q: 'report', limit: 50, mailbox: 'INBOX', after: since, before: since }),
        );

        expect(reads).toHaveLength(1);
        expect(planOf(join(home.homeDir, PATHS.MAIL.DB), reads[0])).toMatch(
            /,LIST SUBQUERY \d+,SCAN emails_fts VIRTUAL TABLE/,
        );
    });

    test('a search by date alone picks its messages from the date index alone', async () => {
        const user = await freshUser('Plan');
        const home = await getHome(user.id);
        const mailDb = new MailDB(home);
        await mailDb.init();

        // It finds nothing, so the one query is the one that picks the messages.
        const reads = queriesOf('prepare', () => mailDb.searchMail({ q: '', limit: 6, before: new Date(0) }));

        expect(reads).toHaveLength(1);
        expect(planOf(join(home.homeDir, PATHS.MAIL.DB), reads[0])).toStartWith(
            'SCAN emails USING COVERING INDEX idx_emails_mailbox_receivedAt',
        );
    });

    test('the indexed folders come from a mailbox index alone', async () => {
        const user = await freshUser('Plan');
        const home = await getHome(user.id);
        const mailDb = new MailDB(home);
        await mailDb.init();

        const reads = queriesOf('prepare', () => mailDb.indexedMailboxes());

        expect(reads).toHaveLength(1);
        expect(planOf(join(home.homeDir, PATHS.MAIL.DB), reads[0])).toMatch(
            /^SCAN emails USING COVERING INDEX idx_emails_mailbox_\w+$/,
        );
    });
});
