import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalDatabase } from '../../lib/core/managed-database';
import { SHARE_REGISTRY_DB_CONFIG, shareRegistryDbConfig } from '../../lib/share/db-config';
import { NotConvertedError } from '../../lib/user/update-accounts';
import { readRows, schemaVersionAt, writeDatabaseAt } from '../db-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';

const DIR = join(TEST_DATA_DIR, 'registry-migration');
mkdirSync(DIR, { recursive: true });
let counter = 0;
const nextDbPath = () => join(DIR, `eigen-${counter++}.db`);

const OLD_ROWS = `INSERT INTO share_registry (fromUserId, targetIdentifier)
                  VALUES ('owner-a', 'anna@acme.test'), ('owner-a', 'team_lowercasedteamid')`;
const ROWS = [
    { fromUserId: 'owner-a', targetIdentifier: 'jan@other.test' },
    { fromUserId: 'team_TeamB', targetIdentifier: 'team_TeamC' },
];
const rowsIn = (filePath: string) =>
    readRows(filePath, 'SELECT fromUserId, targetIdentifier FROM share_registry ORDER BY fromUserId, targetIdentifier');

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

// eigen.db at v2 is the mark that the update pass ran, so only the pass may take a registry with rows there.
describe('eigen.db v2, the registry the update pass rebuilds', () => {
    test('outside the pass, a new file opens at 2 with no rows', async () => {
        const filePath = nextDbPath();

        await (await openLocalDatabase(SHARE_REGISTRY_DB_CONFIG, filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(2);
        expect(rowsIn(filePath)).toEqual([]);
    });

    test('outside the pass, a v1 file with no rows opens at 2', async () => {
        const filePath = nextDbPath();
        writeDatabaseAt(SHARE_REGISTRY_DB_CONFIG, 1, filePath);

        await (await openLocalDatabase(SHARE_REGISTRY_DB_CONFIG, filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(2);
    });

    test('outside the pass, a v1 file with rows is refused with a 503 and stays at 1 with its rows', async () => {
        const filePath = nextDbPath();
        writeDatabaseAt(SHARE_REGISTRY_DB_CONFIG, 1, filePath, (db) => db.run(OLD_ROWS));
        const before = rowsIn(filePath);

        const refused = await rejectionOf(openLocalDatabase(SHARE_REGISTRY_DB_CONFIG, filePath));

        expect(refused instanceof NotConvertedError && refused.status).toBe(503);
        expect(schemaVersionAt(filePath)).toBe(1);
        expect(rowsIn(filePath)).toEqual(before);
    });

    test("in the pass, a v1 file's rows are replaced by the collected ones", async () => {
        const filePath = nextDbPath();
        writeDatabaseAt(SHARE_REGISTRY_DB_CONFIG, 1, filePath, (db) => db.run(OLD_ROWS));

        await (await openLocalDatabase(shareRegistryDbConfig(ROWS), filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(2);
        expect(rowsIn(filePath)).toEqual(ROWS);
    });

    test('in the pass, a new file takes the collected rows, one per pair', async () => {
        const filePath = nextDbPath();

        await (await openLocalDatabase(shareRegistryDbConfig([...ROWS, ROWS[0]]), filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(2);
        expect(rowsIn(filePath)).toEqual(ROWS);
    });
});
