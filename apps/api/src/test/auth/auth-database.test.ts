import { beforeAll, describe, expect, test } from 'bun:test';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { getTestContext } from '../setup';

function pragma(name: string): unknown {
    return getAuthDrizzleDb().$client.query(`PRAGMA ${name}`).values()[0]?.[0];
}

describe('users3.db', () => {
    let sessionToken: string;

    beforeAll(async () => {
        sessionToken = (await getTestContext()).alice.user.sessionToken;
    });

    test('is in WAL, syncs every commit, waits for a busy file and leaves foreign keys off', () => {
        expect(pragma('journal_mode')).toBe('wal');
        expect(pragma('synchronous')).toBe(2);
        expect(pragma('busy_timeout')).toBe(5000);
        expect(pragma('foreign_keys')).toBe(0);
    });

    // total_changes counts the rows one connection wrote, so a write by better-auth shows up on Eigen's handle.
    test('better-auth writes through the same connection', async () => {
        const changes = () => getAuthDrizzleDb().$client.query('SELECT total_changes()').values()[0]?.[0];
        const before = changes();
        await auth.api.createApiKey({
            body: { name: 'one-connection' },
            headers: { cookie: `better-auth.session_token=${sessionToken}` },
        });
        expect(changes()).not.toBe(before);
    });

    const lookups: [string, string][] = [
        ['an app password by its hash', 'SELECT * FROM apikey WHERE key = ?'],
        ["a user's app passwords", 'SELECT * FROM apikey WHERE reference_id = ?'],
        ["a user's password", "SELECT * FROM account WHERE user_id = ? AND provider_id = 'credential'"],
        ["a user's sessions", 'SELECT * FROM session WHERE user_id = ?'],
        ["a team's members", 'SELECT * FROM team_member WHERE team_id = ?'],
        ['a sign-in code or a trusted device', 'SELECT * FROM verification WHERE identifier = ?'],
    ];
    for (const [name, sql] of lookups) {
        test(`finds ${name} through an index`, () => {
            const plan = getAuthDrizzleDb().$client.query(`EXPLAIN QUERY PLAN ${sql}`).values('x');
            expect(plan.map((row) => String(row[3])).join('; ')).toContain('USING INDEX');
        });
    }
});
