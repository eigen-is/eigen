import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkDatabases, UnopenableDatabaseError } from '../../lib/backup/materialize-mount';
import { SHARE_REGISTRY_DB_CONFIG } from '../../lib/share/db-config';
import { countLoopTurns, rejectionOf, TEST_DATA_DIR } from '../setup';
import { holdLock } from './backup-test-helpers';

const dir = mkdtempSync(join(TEST_DATA_DIR, 'check-databases-'));
// A lock that outlasts the check's five-second busy wait holds a test past bun's 5 s default, so those run on CI.
const runSlow = Boolean(process.env['CI'] || process.env['EIGEN_SLOW_TESTS']);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function stampedDatabase(name: string, version: number): string {
    const filePath = join(dir, name);
    const db = new Database(filePath);
    try {
        db.run('CREATE TABLE __schema_version (id INTEGER PRIMARY KEY, version INTEGER NOT NULL)');
        db.run('INSERT INTO __schema_version (id, version) VALUES (1, ?)', [version]);
    } finally {
        db.close();
    }
    return filePath;
}

describe('checkDatabases', () => {
    test('waits out a writer, then judges the database as it is', async () => {
        const current = stampedDatabase('current.db', SHARE_REGISTRY_DB_CONFIG.currentVersion);
        let lock = await holdLock(current, 300);
        await checkDatabases([{ filePath: current, config: SHARE_REGISTRY_DB_CONFIG }]);
        expect(await lock.exited).toBe(0);

        const newer = stampedDatabase('newer.db', SHARE_REGISTRY_DB_CONFIG.currentVersion + 1);
        lock = await holdLock(newer, 300);
        const error = await rejectionOf(checkDatabases([{ filePath: newer, config: SHARE_REGISTRY_DB_CONFIG }]));
        expect(error.message).toContain('newer than this server');
        expect(await lock.exited).toBe(0);
    });

    test('calls a database that is damaged or newer unopenable', async () => {
        const check = (filePath: string) => checkDatabases([{ filePath, config: SHARE_REGISTRY_DB_CONFIG }]);
        const newer = stampedDatabase('newer-verdict.db', SHARE_REGISTRY_DB_CONFIG.currentVersion + 1);
        expect(await rejectionOf(check(newer))).toBeInstanceOf(UnopenableDatabaseError);
        const text = join(dir, 'text.db');
        writeFileSync(text, 'not a database at all, only text that is long enough to fill a header of one');
        expect(await rejectionOf(check(text))).toBeInstanceOf(UnopenableDatabaseError);
    });

    // A rollback reads this as a check that could not run, so it keeps today's data rather than put a backup back.
    test.skipIf(!runSlow)('calls a lock held past the wait no verdict', async () => {
        const busy = stampedDatabase('busy.db', SHARE_REGISTRY_DB_CONFIG.currentVersion);
        const lock = await holdLock(busy, 7000);
        const error = await rejectionOf(checkDatabases([{ filePath: busy, config: SHARE_REGISTRY_DB_CONFIG }]));
        expect(error.message).toBe('database is locked');
        expect(error).not.toBeInstanceOf(UnopenableDatabaseError);
        expect(await lock.exited).toBe(0);
    });

    // The stamp and the quick_check are read on one open, so a lock that outlasts the wait for the stamp fails the
    // check there. It must not read as version 0 and let a newer database through once the lock is gone.
    test.skipIf(!runSlow)('a newer database whose writer outlasts one wait is not passed', async () => {
        const newer = stampedDatabase('newer-busy.db', SHARE_REGISTRY_DB_CONFIG.currentVersion + 1);
        const lock = await holdLock(newer, 7000);
        const error = await rejectionOf(checkDatabases([{ filePath: newer, config: SHARE_REGISTRY_DB_CONFIG }]));
        expect(error.message).toBe('database is locked');
        expect(error).not.toBeInstanceOf(UnopenableDatabaseError);
        expect(await lock.exited).toBe(0);
    });

    test('gives the event loop a turn between every two databases it checks', async () => {
        const names = ['first.db', 'second.db', 'third.db', 'fourth.db'];
        const targets = names.map((name) => ({
            filePath: stampedDatabase(name, SHARE_REGISTRY_DB_CONFIG.currentVersion),
            config: SHARE_REGISTRY_DB_CONFIG,
        }));
        const turns = countLoopTurns();
        try {
            await checkDatabases(targets);
        } finally {
            turns.stop();
        }
        expect(turns.read()).toBeGreaterThanOrEqual(names.length - 1);
    });
});
