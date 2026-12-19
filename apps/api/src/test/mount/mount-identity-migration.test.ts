import type { Database } from 'bun:sqlite';
import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalDatabase } from '../../lib/core/managed-database';
import { MOUNT_DB_CONFIG, mountDbConfig } from '../../lib/mount/db-config';
import { accountsFrom, NotConvertedError } from '../../lib/user/update-accounts';
import { readRows, schemaVersionAt, writeDatabaseAt } from '../db-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';

const DIR = join(TEST_DATA_DIR, 'mount-identity-migration');
mkdirSync(DIR, { recursive: true });
let counter = 0;
const nextDbPath = () => join(DIR, `metadata-${counter++}.db`);

const ANNA = { id: 'annaAAAAAAAAAAAAAAAAAAAAAAAAAAAA', email: 'anna@acme.test' };
const FREELANCER = { id: 'freelancerBBBBBBBBBBBBBBBBBBBBBB', email: 'freelancer@other.test' };
const TEAM = 'team_TeamCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const ACCOUNTS = () =>
    accountsFrom(
        () => [ANNA, FREELANCER],
        (address) => address.endsWith('@acme.test'),
    );

function addPath(db: Database, row: { id: string; type?: string; mimeType?: string; parentId?: string; acl?: object }) {
    db.run(
        `INSERT INTO paths (id, name, type, parentId, ownerId, mimeType, acl, trashedAt, trashedFrom)
         VALUES (?, ?, ?, ?, 'owner', ?, ?, ?, ?)`,
        [
            row.id,
            `${row.id} name`,
            row.type ?? 'file',
            row.parentId ?? 'root',
            row.mimeType ?? 'text/plain',
            row.acl ? JSON.stringify(row.acl) : null,
            row.id.startsWith('trashed') ? 100 : null,
            row.id.startsWith('trashed') ? 'root' : null,
        ],
    );
}

function writeV9(seed: (db: Database) => void): string {
    const filePath = nextDbPath();
    writeDatabaseAt(MOUNT_DB_CONFIG, 9, filePath, (db) => {
        db.run(
            `INSERT INTO paths (id, name, type, ownerId, mimeType) VALUES ('root', 'Drive', 'folder', 'owner', 'x')`,
        );
        seed(db);
    });
    return filePath;
}

const share = (id: string) => ({ id, read: true, write: false });
const aclOf = (filePath: string, id: string): unknown => {
    const [row] = readRows<{ acl: string | null }>(filePath, `SELECT acl FROM paths WHERE id = '${id}'`);
    return row.acl === null ? null : JSON.parse(row.acl);
};

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

describe('metadata.db v10, the list of old sheets', () => {
    test('every sheet is listed, a trashed one and one inside a trashed folder included, and nothing else', async () => {
        const filePath = writeV9((db) => {
            addPath(db, { id: 'sheet', type: 'sheets', mimeType: 'application/eigensheets' });
            addPath(db, { id: 'sheet-data', parentId: 'sheet', mimeType: 'application/x-sqlite3' });
            addPath(db, { id: 'trashed-sheet', type: 'sheets', mimeType: 'application/eigensheets' });
            addPath(db, { id: 'trashed-folder', type: 'folder', mimeType: 'application/eigenfolder' });
            addPath(db, {
                id: 'sheet-in-trash',
                type: 'sheets',
                mimeType: 'application/eigensheets',
                parentId: 'trashed-folder',
            });
            addPath(db, { id: 'doc', type: 'doc', mimeType: 'application/eigendoc' });
            // An uploaded file may carry any type its sender named, and it is no sheet.
            addPath(db, { id: 'file-named-sheet', type: 'file', mimeType: 'application/eigensheets' });
        });

        await (await openLocalDatabase(MOUNT_DB_CONFIG, filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(15);
        const listed = readRows<{ pathId: string }>(filePath, 'SELECT pathId FROM old_sheets ORDER BY pathId');
        expect(listed.map((row) => row.pathId)).toEqual(['sheet', 'sheet-in-trash', 'trashed-sheet']);
    });

    test('a new file runs every migration with no accounts and lists nothing', async () => {
        const filePath = nextDbPath();
        await (await openLocalDatabase(MOUNT_DB_CONFIG, filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(15);
        expect(readRows(filePath, 'SELECT pathId FROM old_sheets')).toEqual([]);
    });

    test('a listed entry goes with its path', async () => {
        const filePath = writeV9((db) =>
            addPath(db, { id: 'sheet', type: 'sheets', mimeType: 'application/eigensheets' }),
        );
        const managed = await openLocalDatabase(MOUNT_DB_CONFIG, filePath);
        managed.db.run(`DELETE FROM paths WHERE id = 'sheet'`);
        await managed.close();

        expect(readRows(filePath, 'SELECT pathId FROM old_sheets')).toEqual([]);
    });
});

describe('metadata.db v11, the share entries', () => {
    test('with the accounts, each address becomes what it names now and every other entry stays', async () => {
        const filePath = writeV9((db) => {
            addPath(db, { id: 'member', acl: [share('Anna@acme.test')] });
            addPath(db, { id: 'outside-member', acl: [share('freelancer@other.test')] });
            addPath(db, { id: 'outsider', acl: [{ id: 'jan@other.test', read: true, write: true }] });
            addPath(db, { id: 'leftover', acl: [share('gone@acme.test'), share('jan@other.test')] });
            addPath(db, { id: 'only-leftover', acl: [share('gone@acme.test')] });
            addPath(db, { id: 'team', acl: [share(TEAM)] });
            addPath(db, { id: 'converted', acl: [share(ANNA.id)] });
            addPath(db, { id: 'private' });
        });
        const logged = spyOn(console, 'warn').mockImplementation(() => {});

        try {
            await (await openLocalDatabase(mountDbConfig(ACCOUNTS()), filePath)).close();

            expect(schemaVersionAt(filePath)).toBe(15);
            expect(aclOf(filePath, 'member')).toEqual([share(ANNA.id)]);
            expect(aclOf(filePath, 'outside-member')).toEqual([share(FREELANCER.id)]);
            expect(aclOf(filePath, 'outsider')).toEqual([{ id: 'jan@other.test', read: true, write: true }]);
            expect(aclOf(filePath, 'leftover')).toEqual([share('jan@other.test')]);
            expect(aclOf(filePath, 'only-leftover')).toBeNull();
            expect(aclOf(filePath, 'team')).toEqual([share(TEAM)]);
            expect(aclOf(filePath, 'converted')).toEqual([share(ANNA.id)]);
            expect(aclOf(filePath, 'private')).toBeNull();
            // Each dropped share is said once, with the item and the address.
            const lines = logged.mock.calls.map((call) => String(call[0]));
            expect(lines.filter((line) => line.includes('gone@acme.test')).length).toBe(2);
            expect(lines.some((line) => line.includes('leftover name'))).toBe(true);
        } finally {
            logged.mockRestore();
        }
    });

    // A later rights change replaces one entry per person, so a second one would keep the rights it had.
    test('entries that come to name one person end as one entry, with the higher rights of the two', async () => {
        const filePath = writeV9((db) => {
            addPath(db, {
                id: 'two-spellings',
                acl: [share('Jan@other.test'), { id: 'jan@other.test', read: true, write: true }, share(TEAM)],
            });
            addPath(db, { id: 'id-and-address', acl: [{ id: ANNA.id, read: true, write: true }, share(ANNA.email)] });
        });

        await (await openLocalDatabase(mountDbConfig(ACCOUNTS()), filePath)).close();

        expect(aclOf(filePath, 'two-spellings')).toEqual([
            { id: 'jan@other.test', read: true, write: true },
            share(TEAM),
        ]);
        expect(aclOf(filePath, 'id-and-address')).toEqual([{ id: ANNA.id, read: true, write: true }]);
    });

    test('with no accounts, a file with an address to convert is refused and keeps it, at every open', async () => {
        const filePath = writeV9((db) => addPath(db, { id: 'member', acl: [share('anna@acme.test')] }));

        for (const _attempt of [1, 2]) {
            const refused = await rejectionOf(openLocalDatabase(MOUNT_DB_CONFIG, filePath));
            expect(refused).toBeInstanceOf(NotConvertedError);
            // Listing the sheets needs no accounts, so that migration stays done.
            expect(schemaVersionAt(filePath)).toBe(10);
            expect(aclOf(filePath, 'member')).toEqual([share('anna@acme.test')]);
        }
    });

    test('with no accounts, a file with no address in a share entry migrates', async () => {
        const filePath = writeV9((db) => {
            addPath(db, { id: 'team', acl: [share(TEAM)] });
            addPath(db, { id: 'private' });
        });

        await (await openLocalDatabase(MOUNT_DB_CONFIG, filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(15);
        expect(aclOf(filePath, 'team')).toEqual([share(TEAM)]);
    });

    test('a database with nothing to convert never reads the accounts', async () => {
        const filePath = writeV9((db) => addPath(db, { id: 'team', acl: [share(TEAM)] }));
        const accounts = accountsFrom(
            () => {
                throw new Error('the accounts were read');
            },
            () => false,
        );

        await (await openLocalDatabase(mountDbConfig(accounts), filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(15);
    });
});

describe('metadata.db v12, the history', () => {
    const GONE = { id: 'goneDDDDDDDDDDDDDDDDDDDDDDDDDDDD', email: 'gone@acme.test' };
    const GUEST = { id: 'guestEEEEEEEEEEEEEEEEEEEEEEEEEEE', email: 'Jan@other.test' };

    function writeV11(seed: (db: Database) => void): string {
        const filePath = nextDbPath();
        writeDatabaseAt(MOUNT_DB_CONFIG, 11, filePath, (db) => {
            db.run(
                `INSERT INTO paths (id, name, type, ownerId, mimeType) VALUES ('root', 'Drive', 'folder', 'owner', 'x')`,
            );
            addPath(db, { id: 'file' });
            seed(db);
        });
        return filePath;
    }

    function addEvent(
        db: Database,
        id: string,
        actor: { id: string; email: string },
        eventType = 'edited',
        details?: object,
    ) {
        db.run(
            `INSERT INTO file_events (id, pathId, eventType, actorUserId, actorEmail, details, createdAt)
             VALUES (?, 'file', ?, ?, ?, ?, 100)`,
            [id, eventType, actor.id, actor.email, details ? JSON.stringify(details) : null],
        );
    }

    const eventsIn = (filePath: string) =>
        readRows<{ id: string; actor: string; details: string | null }>(
            filePath,
            'SELECT id, actor, details FROM file_events ORDER BY rowid',
        ).map((row) => ({ id: row.id, actor: row.actor, details: row.details && JSON.parse(row.details) }));

    test('with the accounts, each actor becomes one reference and the people in the details are converted', async () => {
        const filePath = writeV11((db) => {
            addEvent(db, 'member', ANNA);
            addEvent(db, 'deleted-member', GONE);
            addEvent(db, 'guest', GUEST);
            addEvent(db, 'outside-member', FREELANCER);
            addEvent(db, 'shared', ANNA, 'acl-changed', {
                added: ['anna@acme.test', 'jan@other.test', TEAM],
                removed: ['gone@acme.test', ANNA.id],
            });
            addEvent(db, 'assigned', ANNA, 'assigned', { assignee: 'anna@acme.test', card: 'Plan' });
            addEvent(db, 'assigned-to-nobody', ANNA, 'assigned', { assignee: 'gone@acme.test' });
        });

        await (await openLocalDatabase(mountDbConfig(ACCOUNTS()), filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(15);
        expect(eventsIn(filePath)).toEqual([
            { id: 'member', actor: ANNA.id, details: null },
            { id: 'deleted-member', actor: GONE.id, details: null },
            { id: 'guest', actor: 'jan@other.test', details: null },
            { id: 'outside-member', actor: FREELANCER.id, details: null },
            {
                id: 'shared',
                actor: ANNA.id,
                details: { added: [ANNA.id, 'jan@other.test', TEAM], removed: ['gone@acme.test', ANNA.id] },
            },
            { id: 'assigned', actor: ANNA.id, details: { assignee: ANNA.id, card: 'Plan' } },
            { id: 'assigned-to-nobody', actor: ANNA.id, details: { assignee: 'gone@acme.test' } },
        ]);
        const columns = readRows<{ name: string }>(filePath, 'PRAGMA table_info(file_events)').map((c) => c.name);
        expect(columns).toEqual(['id', 'pathId', 'eventType', 'actor', 'details', 'createdAt']);
    });

    test('a row whose actor names no one goes, with a line in the log, and every other row stays', async () => {
        const filePath = writeV11((db) => {
            addEvent(db, 'before', ANNA);
            addEvent(db, 'old-guest', { id: GUEST.id, email: 'jan@localhost' });
            addEvent(db, 'after', GUEST);
        });
        const logged = spyOn(console, 'warn').mockImplementation(() => {});

        try {
            await (await openLocalDatabase(mountDbConfig(ACCOUNTS()), filePath)).close();

            expect(schemaVersionAt(filePath)).toBe(15);
            expect(eventsIn(filePath)).toEqual([
                { id: 'before', actor: ANNA.id, details: null },
                { id: 'after', actor: 'jan@other.test', details: null },
            ]);
            const lines = logged.mock.calls.map((call) => String(call[0]));
            expect(lines.filter((line) => line.includes('jan@localhost')).length).toBe(1);
            expect(lines.some((line) => line.includes('file name'))).toBe(true);
        } finally {
            logged.mockRestore();
        }
    });

    test('with no accounts, a file with a history row is refused and keeps it, at every open', async () => {
        const filePath = writeV11((db) => addEvent(db, 'member', ANNA));

        for (const _attempt of [1, 2]) {
            const refused = await rejectionOf(openLocalDatabase(MOUNT_DB_CONFIG, filePath));
            expect(refused).toBeInstanceOf(NotConvertedError);
            expect(schemaVersionAt(filePath)).toBe(11);
            expect(readRows(filePath, 'SELECT actorUserId, actorEmail FROM file_events')).toEqual([
                { actorUserId: ANNA.id, actorEmail: ANNA.email },
            ]);
        }
    });

    test('with no accounts, a new file and a file with no history migrate', async () => {
        const empty = writeV11(() => {});
        const fresh = nextDbPath();

        for (const filePath of [empty, fresh]) {
            const managed = await openLocalDatabase(MOUNT_DB_CONFIG, filePath);
            await managed.close();
            expect(schemaVersionAt(filePath)).toBe(15);
            expect(readRows(filePath, 'SELECT * FROM file_events')).toEqual([]);
        }
    });
});
