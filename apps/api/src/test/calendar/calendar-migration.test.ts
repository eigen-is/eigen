import { Database as BunDatabase } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { is, sql } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { CALENDAR_DB_CONFIG } from '../../lib/calendar/db-config';
import { prepareResource, readCalendarTotalSize } from '../../lib/calendar/resource-store';
import * as schema from '../../lib/calendar/schema';
import { PATHS } from '../../lib/config/paths';
import { LocalFilesystem, ManagedDatabase, openLocalDatabase } from '../../lib/core';
import { handleSyncCollection } from '../../lib/dav/sync-collection';
import { formatSyncToken } from '../../lib/dav/sync-token';
import { parseResource } from '../../lib/ical';
import { configAt, readRows, runOn, schemaVersionAt, writeDatabaseAt } from '../db-test-helpers';
import { vcal, veventOf } from '../ics-test-helpers';
import { TEST_DATA_DIR } from '../test-env';

const TEST_DIR = join(TEST_DATA_DIR, 'calendar-migration');
let counter = 0;
const nextDbPath = () => join(TEST_DIR, `calendar-${counter++}.db`);

// A v1 calendar.db as origin/main shipped it: calendar definitions and share grants beside the event rows
// the blob schema drops.
const V1_SQL = `
    CREATE TABLE calendars (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL,
        isDefault INTEGER NOT NULL DEFAULT 0, ctag INTEGER NOT NULL DEFAULT 0, shares TEXT,
        visible INTEGER NOT NULL DEFAULT 1,
        createdAt INTEGER DEFAULT (unixepoch()), updatedAt INTEGER DEFAULT (unixepoch())
    );
    CREATE TABLE shared_calendars (
        id TEXT PRIMARY KEY, ownerUserId TEXT NOT NULL, calendarId TEXT NOT NULL,
        calendarName TEXT NOT NULL, calendarColor TEXT NOT NULL, permission TEXT NOT NULL,
        color TEXT, visible INTEGER NOT NULL DEFAULT 1,
        createdAt INTEGER DEFAULT (unixepoch()), updatedAt INTEGER DEFAULT (unixepoch())
    );
    CREATE INDEX idx_shared_calendars_ownerUserId ON shared_calendars(ownerUserId);
    CREATE TABLE events (
        id TEXT PRIMARY KEY, calendarId TEXT NOT NULL, uid TEXT NOT NULL, title TEXT NOT NULL,
        startTime INTEGER NOT NULL, endTime INTEGER NOT NULL
    );
    CREATE TABLE event_tombstones (id TEXT PRIMARY KEY, calendarId TEXT NOT NULL);
`;

function seedV1Database(dbPath: string): void {
    const raw = new BunDatabase(dbPath, { create: true });
    raw.exec(V1_SQL);
    // Every carried column is seeded away from its default, so a migration dropping one shows up as a change.
    raw.exec(`INSERT INTO calendars (id, name, color, isDefault, ctag, shares, visible)
                  VALUES ('work','Work','#2563eb',1,7,'[{"email":"bob@test.local","permission":"read"}]',0);
              INSERT INTO shared_calendars (id, ownerUserId, calendarId, calendarName, calendarColor, permission, color, visible)
                  VALUES ('s1','u-other','their-cal','Theirs','#16a34a','read','#f59e0b',0);
              INSERT INTO events (id, calendarId, uid, title, startTime, endTime)
                  VALUES ('e1','work','old@eigen','Old row',0,0);
              CREATE TABLE __schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL DEFAULT 0);
              INSERT INTO __schema_version (id, version) VALUES (1, 1);`);
    raw.close();
}

const tablesOf = (mdb: ManagedDatabase<typeof schema>): string[] =>
    (mdb.db.all(sql`SELECT name FROM sqlite_master WHERE type='table'`) as { name: string }[]).map((r) => r.name);

const columnsOf = (mdb: ManagedDatabase<typeof schema>, table: string): string[] =>
    (mdb.db.all(sql.raw(`PRAGMA table_info(${table})`)) as { name: string }[]).map((c) => c.name);

const versionOf = (mdb: ManagedDatabase<typeof schema>): number =>
    (mdb.db.all(sql`SELECT version FROM __schema_version WHERE id = 1`)[0] as { version: number }).version;

describe('calendar database migrations', () => {
    beforeAll(() => {
        mkdirSync(TEST_DIR, { recursive: true });
    });

    afterAll(() => {
        try {
            rmSync(TEST_DIR, { recursive: true, force: true });
        } catch {}
    });

    test('a populated v1 database reaches v2 keeping its calendars and share grants', async () => {
        const dbPath = nextDbPath();
        seedV1Database(dbPath);
        const seconds = Math.floor(Date.now() / 1000);

        const mdb = new ManagedDatabase(configAt(CALENDAR_DB_CONFIG, 2), dbPath, {}, true);
        await mdb.open(0);

        expect(versionOf(mdb)).toBe(2);

        // The half no blob carries: a calendar's name and colors, and grants other Homes point at.
        expect(mdb.db.all(sql`SELECT id, name, color, isDefault, visible, ctag, shares FROM calendars`)).toEqual([
            {
                id: 'work',
                name: 'Work',
                color: '#2563eb',
                isDefault: 1,
                visible: 0,
                ctag: 7,
                shares: '[{"email":"bob@test.local","permission":"read"}]',
            },
        ]);
        expect(
            mdb.db.all(sql`SELECT id, ownerUserId, calendarId, calendarName, calendarColor, permission, color, visible
                           FROM shared_calendars`),
        ).toEqual([
            {
                id: 's1',
                ownerUserId: 'u-other',
                calendarId: 'their-cal',
                calendarName: 'Theirs',
                calendarColor: '#16a34a',
                permission: 'read',
                color: '#f59e0b',
                visible: 0,
            },
        ]);

        // The carried generation is clock-seeded, so every token a client holds from before is refused.
        const carried = mdb.db.all(sql`SELECT syncGen FROM calendars`) as { syncGen: number }[];
        expect(carried[0].syncGen).toBeGreaterThanOrEqual(seconds);

        // Every event row is dropped: its bytes lived in files the new schema does not adopt.
        expect(mdb.db.all(sql`SELECT * FROM events`)).toEqual([]);
        expect(tablesOf(mdb)).not.toContain('event_tombstones');
        expect(mdb.db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);

        await mdb.close();
    });

    test('a fresh database reaches the same blob shape', async () => {
        const mdb = new ManagedDatabase(CALENDAR_DB_CONFIG, nextDbPath());
        await mdb.open(0);

        expect(versionOf(mdb)).toBe(CALENDAR_DB_CONFIG.currentVersion);
        const tables = tablesOf(mdb);
        expect(tables).toContain('calendars');
        expect(tables).toContain('shared_calendars');
        expect(tables).toContain('resources');
        expect(tables).toContain('events');
        expect(tables).toContain('resource_tombstones');
        expect(tables).not.toContain('pending_writes');
        expect(tables).not.toContain('event_tombstones');

        const cols = columnsOf(mdb, 'resources');
        expect(cols).toContain('ics');
        expect(cols).not.toContain('uriKey');
        expect(cols).not.toContain('mtime');
        expect(cols).not.toContain('size');
        expect(columnsOf(mdb, 'resource_tombstones')).not.toContain('uriKey');

        // The calendars are init's to seed, so the migration leaves the table empty.
        expect(mdb.db.all(sql`SELECT * FROM calendars`)).toEqual([]);

        await mdb.close();
    });

    // The DDL creates the indexes and the drizzle schema is what a query plan is read against, so a query
    // can only be proven to seek if the two declare the same set — uniqueness included, because a uri or a
    // uid the DDL left non-unique lets a duplicate in that the schema says cannot exist.
    test('the migration and the schema declare the same indexes, unique flags included', async () => {
        const mdb = new ManagedDatabase(CALENDAR_DB_CONFIG, nextDbPath());
        await mdb.open(0);

        const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
        const declared = Object.values(schema)
            .filter((table) => is(table, SQLiteTable))
            .flatMap((table) =>
                getTableConfig(table).indexes.map((index) => ({
                    name: index.config.name,
                    unique: !!index.config.unique,
                })),
            )
            .sort(byName);
        // Every table in the file, not only the declared ones, so an index on a table the schema forgot shows up.
        const created = mdb.db
            .all<{
                name: string;
            }>(sql.raw("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"))
            .flatMap((table) =>
                mdb.db.all<{ name: string; unique: number; origin: string }>(
                    sql.raw(`PRAGMA index_list("${table.name}")`),
                ),
            )
            // 'c' is an index the DDL created; 'pk' and 'u' are the implicit ones a PRIMARY KEY or a UNIQUE
            // column constraint mints, which no drizzle index() declares.
            .filter((row) => row.origin === 'c')
            .map((row) => ({ name: row.name, unique: row.unique === 1 }))
            .sort(byName);

        expect(created).toEqual(declared);
        await mdb.close();
    });
});

// Eigen 0.5.0 empties every calendar: no stored event is rewritten, and people share a calendar again when they need to.
describe('calendar.db v3, emptied at the update to 0.5.0', () => {
    const seedV2 = (dbPath: string): void =>
        writeDatabaseAt(CALENDAR_DB_CONFIG, 2, dbPath, (db) => {
            db.exec(`
                INSERT INTO calendars (id, name, color, isDefault, visible, ctag, syncGen, shares)
                    VALUES ('work', 'Work', '#2563eb', 1, 0, 7, 5,
                            '[{"targetId":"bob@test.local","permission":"read"}]'),
                           ('home', 'Home', '#16a34a', 0, 1, 0, 9, NULL);
                INSERT INTO resources (id, calendarId, uri, uid, ics, etag, resourceCtag)
                    VALUES ('r1', 'work', 'one.ics', 'one@eigen', x'00', 'e', 7);
                INSERT INTO events (id, resourceId, calendarId, uid, title, startTime, endTime)
                    VALUES ('e1', 'r1', 'work', 'one@eigen', 'Standup', 0, 0);
                INSERT INTO resource_tombstones (calendarId, uri, deletedAtCtag) VALUES ('work', 'gone.ics', 6);
                INSERT INTO shared_calendars (id, ownerUserId, calendarId, calendarName, calendarColor, permission)
                    VALUES ('s1', 'u-other', 'their-cal', 'Theirs', '#16a34a', 'read');
            `);
        });

    test('a v2 file loses its events, tombstones and shares, and keeps each calendar with its name and color', async () => {
        const dbPath = nextDbPath();
        seedV2(dbPath);

        await (await openLocalDatabase(configAt(CALENDAR_DB_CONFIG, 3), dbPath)).close();

        expect(schemaVersionAt(dbPath)).toBe(3);
        for (const table of ['resources', 'events', 'resource_tombstones', 'shared_calendars']) {
            expect(readRows(dbPath, `SELECT * FROM ${table}`)).toEqual([]);
        }
        expect(
            readRows(dbPath, 'SELECT id, name, color, isDefault, visible, shares FROM calendars ORDER BY id'),
        ).toEqual([
            { id: 'home', name: 'Home', color: '#16a34a', isDefault: 0, visible: 1, shares: null },
            { id: 'work', name: 'Work', color: '#2563eb', isDefault: 1, visible: 0, shares: null },
        ]);
    });

    test('a sync token from before the update is refused, so a phone starts over and finds nothing', async () => {
        const dbPath = nextDbPath();
        seedV2(dbPath);
        const before = formatSyncToken({ syncGen: 5, ctag: 7 });

        await (await openLocalDatabase(configAt(CALENDAR_DB_CONFIG, 3), dbPath)).close();

        const [state] = readRows<{ syncGen: number; ctag: number }>(
            dbPath,
            `SELECT syncGen, ctag FROM calendars WHERE id = 'work'`,
        );
        expect(state.ctag).not.toBe(7);
        const answer = await handleSyncCollection<never>(before, {
            state,
            list: async () => [],
            changedSince: async () => [],
            deletedSince: async () => [],
            href: (uri) => uri,
            row: async () => '',
        });
        expect(answer.status).toBe(403);
        expect(await answer.text()).toContain('valid-sync-token');
    });

    test('a new file runs it on empty tables', async () => {
        const dbPath = nextDbPath();

        await (await openLocalDatabase(configAt(CALENDAR_DB_CONFIG, 3), dbPath)).close();

        expect(schemaVersionAt(dbPath)).toBe(3);
        expect(readRows(dbPath, 'SELECT * FROM calendars')).toEqual([]);
    });
});

describe('calendar.db v4, an index of the series', () => {
    test('a v3 file gets the index and keeps its rows', async () => {
        const dbPath = nextDbPath();
        writeDatabaseAt(CALENDAR_DB_CONFIG, 3, dbPath, (db) => {
            db.exec(`
                INSERT INTO calendars (id, name, color) VALUES ('work', 'Work', '#2563eb');
                INSERT INTO resources (id, calendarId, uri, uid, ics, etag, resourceCtag)
                    VALUES ('r1', 'work', 'one.ics', 'one@eigen', x'00', 'e', 1);
                INSERT INTO events (id, resourceId, calendarId, uid, title, startTime, endTime, rrule, parentEventId)
                    VALUES ('series', 'r1', 'work', 'one@eigen', 'Standup', 10, 20, 'FREQ=WEEKLY', NULL),
                           ('override', 'r1', 'work', 'one@eigen', 'Standup', 30, 40, NULL, 'series');
            `);
        });
        const before = readRows(dbPath, 'SELECT * FROM events ORDER BY id');

        await (await openLocalDatabase(configAt(CALENDAR_DB_CONFIG, 4), dbPath)).close();

        expect(schemaVersionAt(dbPath)).toBe(4);
        expect(readRows(dbPath, "SELECT name FROM sqlite_master WHERE name = 'idx_events_calendar_series'")).toEqual([
            { name: 'idx_events_calendar_series' },
        ]);
        expect(readRows(dbPath, 'SELECT * FROM events ORDER BY id')).toEqual(before);
    });
});

describe('calendar.db v5, who may see an event and whether it takes up time', () => {
    const DAILY = ['DTSTART:20270301T090000Z', 'RRULE:FREQ=DAILY;COUNT=5'];
    const THIRD = ['RECURRENCE-ID:20270303T090000Z', 'DTSTART:20270303T120000Z'];
    const named = (id: string, ...lines: string[]) => veventOf('one@else', [...lines, `X-EIGEN-EVENT-ID:${id}`]);

    // A v4 file as its store left it: the bytes and the rows projected from them. `damage` edits the bytes alone.
    function seedV4(dbPath: string, files: string[][][], damage = (ics: string) => ics): void {
        writeDatabaseAt(CALENDAR_DB_CONFIG, 4, dbPath, (db) => {
            db.exec(`INSERT INTO calendars (id, name, color) VALUES ('work', 'Work', '#2563eb')`);
            const addFile = db.prepare(
                `INSERT INTO resources (id, calendarId, uri, uid, ics, etag, resourceCtag) VALUES (?, 'work', ?, ?, ?, 'e', 1)`,
            );
            const addRow = db.prepare(
                `INSERT INTO events (id, resourceId, calendarId, uid, title, startTime, endTime, parentEventId, status)
                 VALUES (?, ?, 'work', ?, ?, 0, 0, ?, ?)`,
            );
            for (const [index, events] of files.entries()) {
                const { id, uid, text, rows } = prepareResource('work', parseResource(vcal(...events)), null);
                addFile.run(id, `${index}.ics`, `${uid}-${index}`, Buffer.from(damage(text)));
                for (const row of rows) {
                    addRow.run(row.id, id, uid, row.title, row.parentEventId ?? null, row.status ?? 'confirmed');
                }
            }
        });
    }

    const marksIn = (dbPath: string) =>
        Object.fromEntries(
            readRows<{ id: string; visibility: string; availability: string }>(
                dbPath,
                'SELECT id, visibility, availability FROM events ORDER BY id',
            ).map((row) => [row.id, `${row.visibility} ${row.availability}`]),
        );

    const migrate = async (dbPath: string) => {
        await (await openLocalDatabase(CALENDAR_DB_CONFIG, dbPath)).close();
        return marksIn(dbPath);
    };

    test('each row gets what its file says', async () => {
        const dbPath = nextDbPath();
        const deleted = 'EXDATE:20270304T090000Z';
        const deletedStamp = (id: string) => `X-EIGEN-EXDATE;X-EIGEN-EVENT-ID=${id};X-EIGEN-SEQ=0:2027-03-04`;
        seedV4(dbPath, [
            [named('plain', ...DAILY)],
            [named('outlook', ...DAILY, 'CLASS:PUBLIC', 'TRANSP:OPAQUE')],
            [
                named('secret', ...DAILY, deleted, deletedStamp('secret-gone'), 'CLASS:PRIVATE'),
                named('secret-date', ...THIRD),
            ],
            [
                named('open', ...DAILY, deleted, deletedStamp('open-gone')),
                named('open-secret-date', ...THIRD, 'CLASS:PRIVATE'),
            ],
            [named('confidential', ...DAILY, 'A.CLASS:CONFIDENTIAL')],
            [named('folded', ...DAILY, `${'G'.repeat(72)}.CLASS:PRIVATE`)],
            [
                named('free', ...DAILY, 'TRANSP:transparent', deleted, deletedStamp('free-gone')),
                named('free-date', ...THIRD),
            ],
            [named('text', ...DAILY, 'SUMMARY:CLASS TRANSPARENT')],
        ]);

        expect(await migrate(dbPath)).toEqual({
            plain: 'public busy',
            outlook: 'public busy',
            secret: 'private busy',
            'secret-date': 'private busy',
            'secret-gone': 'private busy',
            open: 'public busy',
            'open-secret-date': 'private busy',
            'open-gone': 'public busy',
            confidential: 'private busy',
            folded: 'private busy',
            free: 'public free',
            'free-date': 'public busy',
            'free-gone': 'public busy',
            text: 'public busy',
        });
        expect(schemaVersionAt(dbPath)).toBe(5);
    });

    test.each<[string, (ics: string) => string]>([
        ['does not parse', (ics) => ics.replace('END:VCALENDAR', '')],
        ['ends its event before the CLASS', (ics) => ics.replace('CLASS:PRIVATE', 'END:VEVENT\r\nCLASS:PRIVATE')],
        ['names no row', (ics) => ics.replace(/X-EIGEN-EVENT-ID:.*\r\n/g, '')],
        ['names two events alike', (ics) => ics.replace('EVENT-ID:date', 'EVENT-ID:series')],
        [
            'names another row',
            (ics) => ics.replace('EVENT-ID:series', 'EVENT-ID:other').replace('EVENT-ID:date', 'EVENT-ID:b'),
        ],
    ])('a file that %s is private where it has a CLASS, and the calendar opens', async (_, damage) => {
        const dbPath = nextDbPath();
        // The private date comes first, so an id both events carry would end on the public one.
        seedV4(dbPath, [[named('date', ...THIRD, 'CLASS:PRIVATE'), named('series', ...DAILY)]], damage);
        expect(await migrate(dbPath)).toEqual({ series: 'private busy', date: 'private busy' });

        const withoutClass = nextDbPath();
        seedV4(
            withoutClass,
            [[named('series', ...DAILY, 'TRANSP:TRANSPARENT'), named('date', ...THIRD)]],
            () => 'TRANSPARENT',
        );
        expect(await migrate(withoutClass)).toEqual({ series: 'public busy', date: 'public busy' });
    });

    test('a stop halfway leaves version 4 whole, and the next open does it again', async () => {
        const dbPath = nextDbPath();
        seedV4(dbPath, [[named('first', ...DAILY, 'CLASS:PRIVATE')], [named('second', ...DAILY, 'CLASS:PRIVATE')]]);
        const before = readRows(dbPath, 'SELECT * FROM events ORDER BY id');
        // The first row is marked, and the second fails.
        runOn(
            dbPath,
            `CREATE TRIGGER stop_halfway BEFORE UPDATE ON events
                WHEN (SELECT COUNT(*) FROM events WHERE updatedAt = -1) = 1 BEGIN SELECT RAISE(ABORT, 'stopped'); END`,
        );
        runOn(
            dbPath,
            `CREATE TRIGGER count_marks AFTER UPDATE ON events WHEN NEW.updatedAt <> -1
                BEGIN UPDATE events SET updatedAt = -1 WHERE id = NEW.id; END`,
        );

        const failure = await openLocalDatabase(CALENDAR_DB_CONFIG, dbPath).then(
            () => null,
            (error: unknown) => String(error),
        );
        expect(failure).toContain('stopped');
        expect(schemaVersionAt(dbPath)).toBe(4);
        expect(readRows(dbPath, 'SELECT * FROM events ORDER BY id')).toEqual(before);

        runOn(dbPath, 'DROP TRIGGER stop_halfway');
        runOn(dbPath, 'DROP TRIGGER count_marks');
        expect(await migrate(dbPath)).toEqual({ first: 'private busy', second: 'private busy' });
    });
});

describe('cold sizing', () => {
    // The admin Users page sizes a home nobody booted, so it reads a calendar that may still be at the old shape.
    test('a calendar still at v1 sizes as 0 instead of selecting a table it does not have yet', async () => {
        const homeDir = join(TEST_DIR, `home-${counter++}`);
        mkdirSync(join(homeDir, PATHS.CALENDAR.ROOT), { recursive: true });
        seedV1Database(join(homeDir, PATHS.CALENDAR.DB));

        expect(await readCalendarTotalSize(new LocalFilesystem(homeDir))).toBe(0);
    });
});
