import type { Database } from 'bun:sqlite';
import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalDatabase } from '../../lib/core/managed-database';
import { MOUNT_DB_CONFIG, mountDbConfig } from '../../lib/mount/db-config';
import { accountsFrom, NotConvertedError } from '../../lib/user/update-accounts';
import { readRows, schemaVersionAt, writeDatabaseAt } from '../db-test-helpers';
import { TEST_DATA_DIR } from '../setup';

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

        expect(schemaVersionAt(filePath)).toBe(11);
        const listed = readRows<{ pathId: string }>(filePath, 'SELECT pathId FROM old_sheets ORDER BY pathId');
        expect(listed.map((row) => row.pathId)).toEqual(['sheet', 'sheet-in-trash', 'trashed-sheet']);
    });

    test('a new file runs every migration with no accounts and lists nothing', async () => {
        const filePath = nextDbPath();
        await (await openLocalDatabase(MOUNT_DB_CONFIG, filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(11);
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

            expect(schemaVersionAt(filePath)).toBe(11);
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
            const refused = await openLocalDatabase(MOUNT_DB_CONFIG, filePath).catch((error: unknown) => error);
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

        expect(schemaVersionAt(filePath)).toBe(11);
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

        expect(schemaVersionAt(filePath)).toBe(11);
    });
});
