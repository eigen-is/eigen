import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { ensureAuthSchemaColumns } from '../../lib/auth/auth-schema-columns';

// An install made before the table, as users3.db is at its first start after the update.
function olderInstall(): Database {
    const db = new Database(':memory:');
    db.run(`CREATE TABLE "user" ("id" text PRIMARY KEY NOT NULL, "name" text NOT NULL)`);
    return db;
}

// The mail_address table holds the addresses on the mail domain that a team owns, whether they take mail from inside only,
// and whether the team has a mailbox of its own.
describe('The mail_address table', () => {
    test('an install made before the table gets it at the next start, and a second start changes nothing', () => {
        const db = olderInstall();
        ensureAuthSchemaColumns(db);
        db.run(
            `INSERT INTO "mail_address" ("address", "team_id", "internal_only") VALUES ('sales@test.eigen.is', 'team_a', 1)`,
        );
        ensureAuthSchemaColumns(db);

        const columns = db.query<{ name: string }, []>(`PRAGMA table_info("mail_address")`).all();
        expect(columns.map((column) => column.name)).toEqual([
            'address',
            'team_id',
            'user_id',
            'internal_only',
            'mailbox',
            'alias',
        ]);
        expect(db.query('SELECT * FROM "mail_address"').all()).toEqual([
            {
                address: 'sales@test.eigen.is',
                team_id: 'team_a',
                user_id: null,
                internal_only: 1,
                mailbox: 0,
                alias: 0,
            },
        ]);
    });

    // As made by a build that had the table but knew no team mailbox.
    test('a table without the mailbox column gets it, and its rows stay as copies to every member', () => {
        const db = olderInstall();
        db.run(`CREATE TABLE "mail_address" (
            "address" text PRIMARY KEY NOT NULL,
            "team_id" text,
            "user_id" text,
            "internal_only" integer NOT NULL DEFAULT 0,
            CHECK (("team_id" IS NULL) <> ("user_id" IS NULL)),
            CHECK ("address" = lower("address"))
        )`);
        db.run(`INSERT INTO "mail_address" ("address", "team_id", "internal_only") VALUES
            ('billing@test.eigen.is', 'team_b', 1), ('sales@test.eigen.is', 'team_a', 0)`);

        ensureAuthSchemaColumns(db);
        ensureAuthSchemaColumns(db);

        expect(db.query('SELECT * FROM "mail_address" ORDER BY "address"').all()).toEqual([
            {
                address: 'billing@test.eigen.is',
                team_id: 'team_b',
                user_id: null,
                internal_only: 1,
                mailbox: 0,
                alias: 0,
            },
            {
                address: 'sales@test.eigen.is',
                team_id: 'team_a',
                user_id: null,
                internal_only: 0,
                mailbox: 0,
                alias: 0,
            },
        ]);
    });

    // As made by a build that knew a team mailbox but no extra address: each team's one row stays its main address.
    test('a table without the alias column gets it with its unique index, and every row stays a main address', () => {
        const db = olderInstall();
        db.run(`CREATE TABLE "mail_address" (
            "address" text PRIMARY KEY NOT NULL,
            "team_id" text,
            "user_id" text,
            "internal_only" integer NOT NULL DEFAULT 0,
            "mailbox" integer NOT NULL DEFAULT 0,
            CHECK (("team_id" IS NULL) <> ("user_id" IS NULL)),
            CHECK ("address" = lower("address"))
        )`);
        db.run(`INSERT INTO "mail_address" ("address", "team_id", "mailbox") VALUES
            ('desk@test.eigen.is', 'team_d', 1), ('sales@test.eigen.is', 'team_a', 0)`);

        ensureAuthSchemaColumns(db);
        ensureAuthSchemaColumns(db);

        expect(db.query('SELECT "address", "mailbox", "alias" FROM "mail_address" ORDER BY "address"').all()).toEqual([
            { address: 'desk@test.eigen.is', mailbox: 1, alias: 0 },
            { address: 'sales@test.eigen.is', mailbox: 0, alias: 0 },
        ]);
        expect(() =>
            db.run(`INSERT INTO "mail_address" ("address", "team_id") VALUES ('help@test.eigen.is', 'team_a')`),
        ).toThrow('UNIQUE constraint failed');
    });

    test('a team has one main address and any number of extra ones', () => {
        const db = olderInstall();
        ensureAuthSchemaColumns(db);
        const insert = (address: string, teamId: string, alias: number) =>
            db.run(`INSERT INTO "mail_address" ("address", "team_id", "alias") VALUES (?, ?, ?)`, [
                address,
                teamId,
                alias,
            ]);

        insert('support@test.eigen.is', 'team_a', 0);
        insert('sales@test.eigen.is', 'team_b', 0);
        insert('press@test.eigen.is', 'team_a', 1);
        insert('contact@test.eigen.is', 'team_a', 1);
        expect(() => insert('help@test.eigen.is', 'team_a', 0)).toThrow('UNIQUE constraint failed');
        expect(db.query('SELECT count(*) AS rows FROM "mail_address"').get()).toEqual({ rows: 4 });
    });

    test('an address is stored in lower case', () => {
        const db = olderInstall();
        ensureAuthSchemaColumns(db);
        const insert = (address: string) =>
            db.run(`INSERT INTO "mail_address" ("address", "team_id") VALUES (?, 'team_a')`, [address]);

        expect(() => insert('Sales@test.eigen.is')).toThrow('CHECK constraint failed');
        insert('sales@test.eigen.is');
        expect(db.query('SELECT "address" FROM "mail_address"').all()).toEqual([{ address: 'sales@test.eigen.is' }]);
    });

    test('a row names exactly one owner', () => {
        const db = olderInstall();
        ensureAuthSchemaColumns(db);
        const insert = (address: string, teamId: string | null, userId: string | null) =>
            db.run(`INSERT INTO "mail_address" ("address", "team_id", "user_id") VALUES (?, ?, ?)`, [
                address,
                teamId,
                userId,
            ]);

        expect(() => insert('nobody@test.eigen.is', null, null)).toThrow('CHECK constraint failed');
        expect(() => insert('both@test.eigen.is', 'team_a', 'user_a')).toThrow('CHECK constraint failed');
        insert('team@test.eigen.is', 'team_a', null);
        insert('user@test.eigen.is', null, 'user_a');
        expect(db.query('SELECT "address", "internal_only" FROM "mail_address" ORDER BY "address"').all()).toEqual([
            { address: 'team@test.eigen.is', internal_only: 0 },
            { address: 'user@test.eigen.is', internal_only: 0 },
        ]);
    });
});
