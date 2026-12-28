import { Database as BunDatabase, Statement } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { like, sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { CALENDAR_DB_CONFIG } from '../../lib/calendar/db-config';
import { COMMENT_INDEX_DB_CONFIG } from '../../lib/chat/comment-db-config';
import { CHAT_ROOM_DB_CONFIG } from '../../lib/chat/db-config';
import { COLLAB_DB_CONFIG } from '../../lib/collab/db-config';
import { CONTACTS_DB_CONFIG } from '../../lib/contacts/db-config';
import type { DatabaseConfig } from '../../lib/core';
import { eventLoopTurn, ManagedDatabase } from '../../lib/core';
import { STATEMENTS_PER_CONNECTION } from '../../lib/core/managed-database';
import { SHARED_DB_CONFIG } from '../../lib/drive/db-config';
import { MAIL_DB_CONFIG } from '../../lib/mail/db-config';
import { mountDbConfig } from '../../lib/mount/db-config';
import { notificationCenterDbConfig } from '../../lib/notification-center/db-config';
import { shareRegistryDbConfig } from '../../lib/share/db-config';
import { NO_ACCOUNTS } from '../../lib/user/update-accounts';
import { DEFAULT_RETENTION } from '../../lib/versioning/retention';
import { WAITLIST_DB_CONFIG } from '../../lib/waitlist/db-config';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { eventually } from '../wait-test-helpers';

const TEST_DIR = join(TEST_DATA_DIR, 'managed-db');
const items = sqliteTable('items', { id: integer('id').primaryKey({ autoIncrement: true }), v: text('v') });
type Schema = { items: typeof items };

function makeConfig(writesPerSnapshot: number): DatabaseConfig<Schema> {
    return {
        name: 'test-md',
        currentVersion: 1,
        schema: { items },
        migrations: [
            { version: 1, up: (db) => db.run('CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)') },
        ],
        snapshot: { policy: DEFAULT_RETENTION, writesPerSnapshot },
        synchronous: 'NORMAL',
    };
}

let counter = 0;
const nextDbPath = () => join(TEST_DIR, `md-${counter++}.db`);

beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
afterAll(() => {
    try {
        rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
});

describe('ManagedDatabase open-vs-create intent', () => {
    test('mustExist refuses to create a missing database instead of silently making an empty one', async () => {
        // The caller knows from metadata.db that the db exists, so a missing file throws instead of
        // opening as a new empty database.
        const db = new ManagedDatabase(makeConfig(1000), nextDbPath(), {}, true);
        expect(await rejectionOf(db.open(0))).toBeInstanceOf(Error);
    });

    test('mustExist refuses an existing-but-empty (0-byte) database', async () => {
        // A 0-byte file is a valid empty SQLite, so { create: false } opens it happily — the exact
        // shape a failed S3 GET leaves. mustExist must reject it rather than serve an empty db.
        const dbPath = nextDbPath();
        writeFileSync(dbPath, '');
        const db = new ManagedDatabase(makeConfig(1000), dbPath, {}, true);
        expect(await rejectionOf(db.open(0))).toBeInstanceOf(Error);
    });
});

describe('ManagedDatabase durability class', () => {
    // synchronous: 1 = NORMAL, 2 = FULL. temp_store: 2 = MEMORY.
    const pragmaOf = (mdb: ManagedDatabase<Schema>, pragma: 'synchronous' | 'temp_store') =>
        mdb.db.all<Record<string, number>>(sql.raw(`PRAGMA ${pragma}`))[0][pragma];

    test.each([
        ['NORMAL', 1],
        ['FULL', 2],
    ] as const)(
        'a config naming %s gets it, whatever the SQLite build defaults to, and temp tables in memory',
        async (synchronous, expected) => {
            const mdb = new ManagedDatabase({ ...makeConfig(1000), synchronous }, nextDbPath());
            await mdb.open(0);
            expect(pragmaOf(mdb, 'synchronous')).toBe(expected);
            expect(pragmaOf(mdb, 'temp_store')).toBe(2);
            await mdb.close({ skipFinalSnapshot: true });
        },
    );

    // Pins the owner's ruling: an index or a database whose clients re-send runs NORMAL, the only copy runs FULL.
    test('each production database runs its class', () => {
        const classes = Object.fromEntries(
            [
                MAIL_DB_CONFIG,
                COLLAB_DB_CONFIG,
                CHAT_ROOM_DB_CONFIG,
                COMMENT_INDEX_DB_CONFIG,
                SHARED_DB_CONFIG,
                CONTACTS_DB_CONFIG,
                CALENDAR_DB_CONFIG,
                WAITLIST_DB_CONFIG,
                shareRegistryDbConfig(null),
                notificationCenterDbConfig(NO_ACCOUNTS),
                mountDbConfig(NO_ACCOUNTS),
            ].map((c) => [c.name, c.synchronous]),
        );
        expect(classes).toEqual({
            mail: 'NORMAL',
            collab: 'NORMAL',
            shared: 'NORMAL',
            chatroom: 'FULL',
            'comment-index': 'FULL',
            contacts: 'FULL',
            calendar: 'FULL',
            waitlist: 'FULL',
            'share-registry': 'FULL',
            'notification-center': 'FULL',
            'mount-metadata': 'FULL',
        });
    });
});

describe('ManagedDatabase migration rollback', () => {
    test('a migration that throws mid-way rolls back atomically and leaves the db reopenable at v1', async () => {
        const dbPath = nextDbPath();
        const v1 = new ManagedDatabase(makeConfig(1000), dbPath, {});
        await v1.open(0);
        v1.db.insert(items).values({ v: 'v1-data' }).run();
        await v1.close({ skipFinalSnapshot: true });

        // The v2 migration executes DDL + DML, then throws — open() must reject and the
        // BEGIN/ROLLBACK wrapper must discard BOTH statements, not just the version bump.
        const failing: DatabaseConfig<Schema> = {
            ...makeConfig(1000),
            currentVersion: 2,
            migrations: [
                ...makeConfig(1000).migrations,
                {
                    version: 2,
                    up: (db) => {
                        db.run('ALTER TABLE items ADD COLUMN extra TEXT');
                        db.run("INSERT INTO items (v) VALUES ('v2-row')");
                        throw new Error('migration boom');
                    },
                },
            ],
        };
        const v2 = new ManagedDatabase(failing, dbPath, {}, true);
        expect((await rejectionOf(v2.open(0))).message).toContain('migration boom');
        // A failed open releases its own raw handle — inspecting the file below needs no close().

        // On-disk state is untouched v1: version stayed 1, no v2 row, no v2 column.
        // (readwrite: a readonly connection can't create the -shm a WAL-mode db needs)
        const raw = new BunDatabase(dbPath, { readwrite: true, create: false });
        expect(raw.query<{ version: number }, []>('SELECT version FROM __schema_version WHERE id = 1').get()).toEqual({
            version: 1,
        });
        expect(raw.query('SELECT v FROM items').all()).toEqual([{ v: 'v1-data' }]);
        expect(
            raw
                .query<{ name: string }, []>('PRAGMA table_info(items)')
                .all()
                .map((c) => c.name),
        ).toEqual(['id', 'v']);
        raw.close();

        // With the failing migration removed, the file reopens cleanly at v1.
        const reopened = new ManagedDatabase(makeConfig(1000), dbPath, {}, true);
        await reopened.open(0);
        expect(reopened.db.select().from(items).all()).toEqual([{ id: 1, v: 'v1-data' }]);
        await reopened.close({ skipFinalSnapshot: true });
    });

    // On a full disk SQLite rolls the transaction back itself, and a second rollback would throw over the reason.
    test('a migration that finds the disk full says so, and changes nothing', async () => {
        const dbPath = nextDbPath();
        const v1 = new ManagedDatabase(makeConfig(1000), dbPath, {});
        await v1.open(0);
        v1.db.insert(items).values({ v: 'v1-data' }).run();
        await v1.close({ skipFinalSnapshot: true });

        const filling: DatabaseConfig<Schema> = {
            ...makeConfig(1000),
            currentVersion: 2,
            migrations: [
                ...makeConfig(1000).migrations,
                {
                    version: 2,
                    up: (db) => {
                        db.run('PRAGMA max_page_count = 1');
                        db.run('INSERT INTO items (v) VALUES (hex(zeroblob(100000)))');
                    },
                },
            ],
        };
        const v2 = new ManagedDatabase(filling, dbPath, {}, true);
        expect((await rejectionOf(v2.open(0))).message).toBe('database or disk is full');

        const reopened = new ManagedDatabase(makeConfig(1000), dbPath, {}, true);
        await reopened.open(0);
        expect(reopened.db.select().from(items).all()).toEqual([{ id: 1, v: 'v1-data' }]);
        await reopened.close({ skipFinalSnapshot: true });
    });
});

describe('ManagedDatabase future-version guard', () => {
    test('refuses to open a database newer than the binary supports', async () => {
        // A rollback to an older binary after a schema bump would otherwise silently open the
        // newer on-disk schema and mangle it. The guard reads __schema_version before migrating
        // and refuses anything past currentVersion.
        const dbPath = nextDbPath();
        const raw = new BunDatabase(dbPath, { create: true });
        raw.exec(`CREATE TABLE __schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL DEFAULT 0);
                  INSERT INTO __schema_version (id, version) VALUES (1, 99);`);
        raw.close();

        const db = new ManagedDatabase(makeConfig(1000), dbPath, {}, true);
        expect((await rejectionOf(db.open(0))).message).toMatch(/newer/);
    });

    test('refuses a schema stamp that is not an integer', async () => {
        // Only our own migrations write the stamp, so anything else is a db we do not understand.
        // `'abc' > 1` is false: without the guard the db opened with no migration run and every
        // query on the missing tables failed later instead of the open failing loud.
        const dbPath = nextDbPath();
        const raw = new BunDatabase(dbPath, { create: true });
        raw.exec(`CREATE TABLE __schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL DEFAULT 0);
                  INSERT INTO __schema_version (id, version) VALUES (1, 'abc');`);
        raw.close();

        const db = new ManagedDatabase(makeConfig(1000), dbPath, {}, true);
        expect((await rejectionOf(db.open(0))).message).toMatch(/schema stamp/);
    });

    test('opens a database sitting at exactly currentVersion', async () => {
        // The guard is `>`, not `>=`: an already-migrated db reopens cleanly at currentVersion.
        const dbPath = nextDbPath();
        const db = new ManagedDatabase(makeConfig(1000), dbPath, {});
        await db.open(0);
        db.db.insert(items).values({ v: 'kept' }).run();
        await db.close({ skipFinalSnapshot: true });

        const reopened = new ManagedDatabase(makeConfig(1000), dbPath, {}, true);
        await reopened.open(0);
        expect(reopened.db.select().from(items).all()).toEqual([{ id: 1, v: 'kept' }]);
        await reopened.close({ skipFinalSnapshot: true });
    });
});

describe('ManagedDatabase snapshot lifecycle', () => {
    test('flush() pushes writes to storage but does NOT take a version snapshot', async () => {
        let syncs = 0;
        let snapshots = 0;
        const db = new ManagedDatabase(makeConfig(3), nextDbPath(), {
            onSync: async () => {
                syncs++;
            },
            onSnapshot: async () => {
                snapshots++;
                return 'taken';
            },
        });
        await db.open(0);
        for (let i = 0; i < 10; i++) db.db.insert(items).values({ v: 'x' }).run();

        await db.flush();

        expect(syncs).toBe(1);
        expect(snapshots).toBe(0);
        await db.close({ skipFinalSnapshot: true });
    });

    test('close() awaits the final snapshot instead of firing and forgetting it', async () => {
        // A snapshot left running would copy the file while the close tears it down.
        let snapshotFinished = false;
        const db = new ManagedDatabase(makeConfig(1000), nextDbPath(), {
            onSync: async () => {},
            onSnapshot: async () => {
                await eventLoopTurn();
                snapshotFinished = true;
                return 'taken';
            },
        });
        await db.open(0);
        db.db.insert(items).values({ v: 'x' }).run();

        await db.close();

        expect(snapshotFinished).toBe(true);
    });

    test('periodic tick still snapshots once the write threshold is crossed', async () => {
        let snapshots = 0;
        const db = new ManagedDatabase(makeConfig(3), nextDbPath(), {
            onSync: async () => {},
            onSnapshot: async () => {
                snapshots++;
                return 'taken';
            },
        });
        await db.open(10);
        for (let i = 0; i < 5; i++) db.db.insert(items).values({ v: 'x' }).run();

        await eventually(async () => snapshots > 0, 'a tick snapshot');
        expect(snapshots).toBe(1);
        await db.close({ skipFinalSnapshot: true });
    });
});

describe('ManagedDatabase lifecycle serialization', () => {
    test('a parked tick makes flush and close queue instead of running a second onSync', async () => {
        // Two onSync callbacks must never stage the same db at once, and a close must not tear the db
        // down with one still in flight.
        let active = 0;
        let overlapped = false;
        const parked = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        let first = true;
        const db = new ManagedDatabase(makeConfig(1000), nextDbPath(), {
            onSync: async () => {
                active++;
                if (active > 1) overlapped = true;
                if (first) {
                    first = false;
                    parked.resolve();
                    await held.promise; // hold the first tick's sync open across everything below
                }
                active--;
            },
        });
        await db.open(5);
        db.db.insert(items).values({ v: 'x' }).run();
        await parked.promise;

        const flushed = db.flush();
        const closing = db.close({ skipFinalSnapshot: true });
        await eventLoopTurn();
        held.resolve();
        await flushed;
        await closing;

        expect(overlapped).toBe(false);
        expect(active).toBe(0); // close awaited the in-flight sync instead of tearing down under it
    });

    test('a flush during a tick snapshot waits for it, then syncs', async () => {
        const parked = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        let syncs = 0;
        const db = new ManagedDatabase(makeConfig(1), nextDbPath(), {
            onSync: async () => {
                syncs++;
            },
            onSnapshot: async () => {
                parked.resolve();
                await held.promise;
                return 'taken';
            },
        });
        await db.open(5);
        db.db.insert(items).values({ v: 'x' }).run();
        await parked.promise;
        const syncsAtPark = syncs;

        db.db.insert(items).values({ v: 'y' }).run();
        const flushed = db.flush();
        await eventLoopTurn();
        expect(syncs).toBe(syncsAtPark);

        held.resolve();
        await flushed;
        expect(syncs).toBe(syncsAtPark + 1);
        await db.close({ skipFinalSnapshot: true });
    });

    test('a close waits for a tick snapshot and leaves the database open under it', async () => {
        const parked = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        let rowsSeenBySnapshot = 0;
        const db: ManagedDatabase<Schema> = new ManagedDatabase(makeConfig(1), nextDbPath(), {
            onSync: async () => {},
            onSnapshot: async () => {
                parked.resolve();
                await held.promise;
                rowsSeenBySnapshot = db.db.select().from(items).all().length;
                return 'taken';
            },
        });
        await db.open(5);
        db.db.insert(items).values({ v: 'x' }).run();
        await parked.promise;

        const closing = db.close({ skipFinalSnapshot: true });
        await eventLoopTurn();
        held.resolve();
        await closing;
        expect(rowsSeenBySnapshot).toBe(1);
    });
});

describe('ManagedDatabase close teardown', () => {
    test('close() tears down (db closed, journals gone, onClose ran) even when onSync throws', async () => {
        // A throwing onSync must not leak the raw db handle and the working copy until process exit. The sync error
        // still reaches the caller, who catches and logs it.
        let onCloseRan = false;
        const dbPath = nextDbPath();
        const db = new ManagedDatabase(makeConfig(1000), dbPath, {
            onSync: async () => {
                throw new Error('sync boom');
            },
            onClose: async () => {
                onCloseRan = true;
            },
        });
        await db.open(0);
        db.db.insert(items).values({ v: 'x' }).run();

        expect((await rejectionOf(db.close({ skipFinalSnapshot: true }))).message).toContain('sync boom');

        expect(onCloseRan).toBe(true);
        expect(() => db.db).toThrow('Database not open');
        expect(existsSync(`${dbPath}-wal`)).toBe(false);
    });
});

describe('ManagedDatabase statement cache', () => {
    test('every drizzle execution path leaves the close strict', async () => {
        // Every execution path drizzle has (run/all/get/values, transactions, savepoints, relational
        // queries) must leave nothing behind, or the close falls back to a lazy one and warns.
        const managed = new ManagedDatabase(makeConfig(1000), nextDbPath());
        await managed.open(0);
        const db = managed.db;
        const warn = spyOn(console, 'warn');

        db.insert(items).values({ v: 'a' }).run();
        db.transaction((tx) => {
            tx.insert(items).values({ v: 'b' }).run();
            tx.transaction((inner) => inner.insert(items).values({ v: 'c' }).run());
        });
        expect(db.select().from(items).all()).toHaveLength(3);
        expect(db.select().from(items).get()?.v).toBe('a');
        expect(db.query.items.findMany().sync()).toHaveLength(3);
        expect(db.select({ v: items.v }).from(items).all()[2]?.v).toBe('c');

        await managed.close({ skipFinalSnapshot: true });
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    test('prepares a SQL once, and finalizes the least recent past the bound and the rest at close', async () => {
        const managed = new ManagedDatabase(makeConfig(1000), nextDbPath());
        await managed.open(0);
        const db = managed.db;
        const prepare = spyOn(BunDatabase.prototype, 'prepare');
        const finalize = spyOn(Statement.prototype, 'finalize');
        try {
            const select = (n: number) => db.all(sql.raw(`SELECT ${n} AS n`));
            expect(select(0)).toEqual([{ n: 0 }]);
            expect(select(0)).toEqual([{ n: 0 }]);
            expect(prepare).toHaveBeenCalledTimes(1);
            expect(finalize).not.toHaveBeenCalled();

            for (let n = 1; n <= STATEMENTS_PER_CONNECTION; n++) select(n);
            expect(finalize).toHaveBeenCalledTimes(1);
            expect(select(0)).toEqual([{ n: 0 }]);
            expect(prepare).toHaveBeenCalledTimes(STATEMENTS_PER_CONNECTION + 2);

            await managed.close({ skipFinalSnapshot: true });
            expect(finalize).toHaveBeenCalledTimes(2 + STATEMENTS_PER_CONNECTION);
        } finally {
            prepare.mockRestore();
            finalize.mockRestore();
        }
    });

    test('a cached statement survives a failed run, an ALTER TABLE and a VACUUM INTO', async () => {
        const managed = new ManagedDatabase(makeConfig(1000), nextDbPath());
        await managed.open(0);
        const db = managed.db;
        db.insert(items).values({ id: 1, v: 'a' }).run();
        expect(() => db.insert(items).values({ id: 1, v: 'again' }).run()).toThrow();
        db.insert(items).values({ id: 2, v: 'b' }).run();
        expect(db.all(sql`SELECT * FROM items ORDER BY id`)).toEqual([
            { id: 1, v: 'a' },
            { id: 2, v: 'b' },
        ]);

        db.run(sql`ALTER TABLE items ADD COLUMN w TEXT`);
        expect(db.all(sql`SELECT * FROM items ORDER BY id`)).toEqual([
            { id: 1, v: 'a', w: null },
            { id: 2, v: 'b', w: null },
        ]);

        const copyPath = `${nextDbPath()}.copy`;
        managed.stageCopy(copyPath);
        const copy = new BunDatabase(copyPath, { readonly: true });
        expect(copy.query('SELECT count(*) AS n FROM items').get()).toEqual({ n: 2 });
        copy.close();
        await managed.close({ skipFinalSnapshot: true });
    });
});

describe('ManagedDatabase close releases the file (no zombie close)', () => {
    test('close → reopen of the SAME path works', async () => {
        // Every working copy reopens at the same temp path, so close() must be strict (statements
        // finalized, see above) and release the file before the next open.
        const dbPath = nextDbPath();
        const db = new ManagedDatabase(makeConfig(1000), dbPath, { onSync: async () => {} });
        await db.open(0);
        db.db.insert(items).values({ v: 'x' }).run();
        await db.close({ skipFinalSnapshot: true });

        const reopened = new ManagedDatabase(makeConfig(1000), dbPath, { onSync: async () => {} }, true);
        await reopened.open(0);
        expect(reopened.db.select().from(items).all()).toHaveLength(1);
        await reopened.close({ skipFinalSnapshot: true });
    });
});

describe('ManagedDatabase dirty tracking', () => {
    test('markDirty() forces the next sync even when nothing changed since the last one', async () => {
        // Crash recovery reuses a temp whose total_changes() reset to 0, so the
        // DB looks clean. markDirty() guarantees the unsynced bytes are re-synced instead
        // of being silently dropped by the close-time cleanupTemp.
        let syncs = 0;
        const db = new ManagedDatabase(makeConfig(1000), nextDbPath(), {
            onSync: async () => {
                syncs++;
            },
        });
        await db.open(0);
        db.db.insert(items).values({ v: 'x' }).run();
        await db.flush();
        expect(syncs).toBe(1);

        // No new writes → not dirty → flush is a no-op.
        await db.flush();
        expect(syncs).toBe(1);

        // markDirty() makes the next flush sync despite an unchanged total_changes().
        db.markDirty();
        await db.flush();
        expect(syncs).toBe(2);

        // The forced sync clears the flag — a subsequent clean flush does nothing.
        await db.flush();
        expect(syncs).toBe(2);

        await db.close({ skipFinalSnapshot: true });
    });

    test('a recovered tail closed without further edits still takes its version entry', async () => {
        // The fresh connection counts no change for the tail a crash left in the temp, so only
        // markDirty() says it holds bytes no snapshot has.
        const dbPath = nextDbPath();
        const crashed = new ManagedDatabase(makeConfig(1000), dbPath);
        await crashed.open(0);
        crashed.db.insert(items).values({ v: 'tail' }).run();
        await crashed.close();

        let snapshots = 0;
        const db = new ManagedDatabase(makeConfig(1000), dbPath, {
            onSync: async () => {},
            onSnapshot: async () => {
                snapshots++;
                return 'taken';
            },
        });
        await db.open(0);
        db.markDirty();
        await db.close();
        expect(snapshots).toBe(1);
    });

    test('a write landing DURING the sync callback stays dirty and re-syncs', async () => {
        // onSync freezes the bytes it stages up front (Mount's VACUUM INTO); a write that lands
        // during the callback's later awaits is NOT in that copy. A watermark set to total_changes() after the await
        // would count that write as synced though it was never staged, so it must stay dirty and re-sync on the next tick.
        let syncs = 0;
        const db = new ManagedDatabase(makeConfig(1000), nextDbPath(), {
            onSync: async () => {
                syncs++;
                // Model the concurrent write: it lands after the (notional) staged copy is frozen,
                // so its bytes never reach storage in THIS sync.
                if (syncs === 1) db.db.insert(items).values({ v: 'concurrent' }).run();
            },
        });
        await db.open(0);
        db.db.insert(items).values({ v: 'first' }).run();

        await db.flush();
        expect(syncs).toBe(1);

        // The concurrent write was never staged, so the db is still dirty and this flush re-syncs
        // it. Under the pre-fix watermark (captured after the await) this was a silent no-op.
        await db.flush();
        expect(syncs).toBe(2);

        await db.close({ skipFinalSnapshot: true });
    });
});

describe('ManagedDatabase checkpoints', () => {
    // One commit of far more than the 1000 WAL frames at which SQLite checkpoints by itself.
    const commitManyPages = (mdb: ManagedDatabase<Schema>) =>
        mdb.db.transaction((tx) => {
            for (let i = 0; i < 1500; i++)
                tx.insert(items)
                    .values({ v: 'x'.repeat(4000) })
                    .run();
        });
    const mainFile = (dbPath: string) => Bun.hash(readFileSync(dbPath));

    test('only a sync writes the main file of a database with an onSync', async () => {
        // onSync copies the main file off the JS thread while commits go on, so a checkpoint during that copy tears it.
        const dbPath = nextDbPath();
        const db = new ManagedDatabase(makeConfig(1000), dbPath, { onSync: async () => {} });
        await db.open(0);
        db.db.insert(items).values({ v: 'first' }).run();
        await db.flush();
        const synced = mainFile(dbPath);

        commitManyPages(db);
        expect(mainFile(dbPath)).toBe(synced);

        await db.flush();
        expect(mainFile(dbPath)).not.toBe(synced);
        await db.close({ skipFinalSnapshot: true });
    });

    test('a database without an onSync keeps the checkpoint SQLite runs by itself', async () => {
        const dbPath = nextDbPath();
        const db = new ManagedDatabase(makeConfig(1000), dbPath);
        await db.open(0);
        const opened = mainFile(dbPath);

        commitManyPages(db);
        expect(mainFile(dbPath)).not.toBe(opened);
        await db.close({ skipFinalSnapshot: true });
    });
});

describe('ManagedDatabase leaves its journals to SQLite', () => {
    test('a clean last close leaves no -wal or -shm behind', async () => {
        const dbPath = nextDbPath();
        const db = new ManagedDatabase(makeConfig(1000), dbPath);
        await db.open(0);
        db.db.insert(items).values({ v: 'x' }).run();
        await db.close({ skipFinalSnapshot: true });

        expect(existsSync(dbPath)).toBe(true);
        expect(existsSync(`${dbPath}-wal`)).toBe(false);
        expect(existsSync(`${dbPath}-shm`)).toBe(false);
    });

    test("a close while another process holds the file keeps that process's writes", async () => {
        // Journals unlinked by hand would leave the second connection writing into a WAL nobody else
        // sees: its writes vanish for the next opener and its later checkpoint corrupts the file.
        const dbPath = nextDbPath();
        const first = new ManagedDatabase(makeConfig(1000), dbPath);
        await first.open(0);
        first.db.insert(items).values({ v: 'first' }).run();

        const other = spawnHolder(dbPath);
        try {
            await other.send('read');
            await first.close({ skipFinalSnapshot: true });
            await other.send('write 20');

            const next = new ManagedDatabase(makeConfig(1000), dbPath);
            await next.open(0);
            expect(countLike(next, 'other-%')).toBe(20);
            next.db.insert(items).values({ v: 'next' }).run();
            await other.send('write 20');
            await other.send('exit');
            await next.close({ skipFinalSnapshot: true });
        } finally {
            other.proc.kill();
        }

        const check = new BunDatabase(dbPath, { readwrite: true, create: false });
        try {
            expect(check.query<{ integrity_check: string }, []>('PRAGMA integrity_check').get()).toEqual({
                integrity_check: 'ok',
            });
            expect(countLikeRaw(check, 'other-%')).toBe(40);
            expect(countLikeRaw(check, 'next')).toBe(1);
        } finally {
            check.close();
        }
    });
});

describe('ManagedDatabase open under contention', () => {
    test('a file still in DELETE mode switches to WAL once a reader in another process lets go', async () => {
        // A pre-WAL file needs an exclusive lock to change its journal mode, so the open waits for the reader.
        const dbPath = nextDbPath();
        const old = new BunDatabase(dbPath, { create: true });
        old.run('CREATE TABLE legacy (x INTEGER)');
        old.close();

        const other = spawnHolder(dbPath);
        try {
            await other.send('hold 300');
            const db = new ManagedDatabase(makeConfig(1000), dbPath);
            await db.open(0);
            expect(db.db.get(sql`PRAGMA journal_mode`)).toEqual(['wal']);
            await db.close({ skipFinalSnapshot: true });
        } finally {
            other.proc.kill();
        }
    });
});

function countLike(db: ManagedDatabase<Schema>, pattern: string): number | undefined {
    return db.db.select({ n: sql<number>`count(*)` }).from(items).where(like(items.v, pattern)).get()?.n;
}

function countLikeRaw(db: BunDatabase, pattern: string): number | undefined {
    return db.query<{ n: number }, [string]>('SELECT count(*) AS n FROM items WHERE v LIKE ?').get(pattern)?.n;
}

// A second process on the same file: each stdin line is one command, answered by one stdout line. `hold <ms>`
// answers once it holds a read lock, and lets go after that many milliseconds.
const HOLDER_SCRIPT = `
import { Database } from 'bun:sqlite';
const db = new Database(process.env.DB_PATH);
db.run('PRAGMA busy_timeout = 5000');
let written = 0;
for await (const line of console) {
    const [command, count] = line.split(' ');
    if (command === 'read') db.query('SELECT count(*) FROM items').get();
    if (command === 'hold') {
        db.run('BEGIN');
        db.query('SELECT count(*) FROM sqlite_master').get();
        setTimeout(() => db.run('COMMIT'), Number(count));
    }
    if (command === 'write') {
        for (let i = 0; i < Number(count); i++) db.run('INSERT INTO items (v) VALUES (?)', ['other-' + written++]);
    }
    if (command === 'exit') db.close(true);
    console.log('done');
    if (command === 'exit') process.exit(0);
}
`;

function spawnHolder(dbPath: string) {
    const proc = Bun.spawn([process.execPath, '-e', HOLDER_SCRIPT], {
        env: { ...process.env, DB_PATH: dbPath },
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'inherit',
    });
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buffered = '';
    const send = async (command: string): Promise<void> => {
        proc.stdin.write(`${command}\n`);
        proc.stdin.flush();
        while (!buffered.includes('\n')) {
            const { value, done } = await reader.read();
            if (done) throw new Error(`the holder process exited before answering ${command}`);
            buffered += decoder.decode(value);
        }
        buffered = buffered.slice(buffered.indexOf('\n') + 1);
    };
    return { proc, send };
}
