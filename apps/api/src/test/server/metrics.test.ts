import { beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { session, user } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { buildServerArchiveName } from '../../lib/backup/paths';
import * as serverConfig from '../../lib/config/server-config';
import { serverManifestOf, writeServerRecord } from '../backup/backup-test-helpers';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { statusOf } from '../rejection-test-helpers';
import { app, createTestGuest, freshUser, getTestContext, present } from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';
import { TEST_DATA_DIR } from '../test-env';

const TOKEN = 'metrics-test-token';
const DAY_MS = 24 * 60 * 60 * 1000;
const LAST_SUCCESS = 'eigen_backup_last_success_timestamp_seconds';

function scrape(authorization?: string): Promise<Response> {
    const headers = new Headers({ 'X-Real-IP': '10.70.0.1' });
    if (authorization !== undefined) headers.set('Authorization', authorization);
    return app.handle(new Request('http://localhost/metrics', { headers }));
}

// Each sample by its name and labels, such as `eigen_users{kind="guest"}`.
async function samples(): Promise<Map<string, number>> {
    const res = await scrape(`Bearer ${TOKEN}`);
    expect(res.status).toBe(200);
    const lines = (await res.text()).split('\n').filter((line) => line !== '' && !line.startsWith('#'));
    return new Map(
        lines.map((line) => {
            const at = line.lastIndexOf(' ');
            return [line.slice(0, at), Number(line.slice(at + 1))];
        }),
    );
}

// How far each sample moves while `act` runs.
async function riseDuring(act: () => Promise<unknown>): Promise<(key: string) => number> {
    const before = await samples();
    await act();
    const after = await samples();
    return (key) => present(after.get(key), key) - present(before.get(key), key);
}

function signIn(email: string, password: string): Promise<Response> {
    return app.handle(
        new Request('http://localhost/auth/sign-in/email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Real-IP': '10.70.1.1' },
            body: JSON.stringify({ email, password }),
        }),
    );
}

describe('GET /metrics', () => {
    restoreEnvAfterEach(['EIGEN_METRICS_TOKEN', 'EIGEN_BACKUPS_DIR']);

    beforeAll(async () => {
        await getTestContext();
    });

    beforeEach(() => {
        process.env['EIGEN_METRICS_TOKEN'] = TOKEN;
    });

    test('is off without a key, an empty 404 as for an unknown path', async () => {
        delete process.env['EIGEN_METRICS_TOKEN'];
        const off = await scrape(`Bearer ${TOKEN}`);
        expect(off.status).toBe(404);
        expect(await off.text()).toBe('');
        process.env['EIGEN_METRICS_TOKEN'] = '';
        expect((await scrape(`Bearer ${TOKEN}`)).status).toBe(404);
    });

    test('is off until setup is done, when there are no accounts to count', async () => {
        const required = spyOn(serverConfig, 'isSetupRequired').mockReturnValue(true);
        try {
            expect((await scrape(`Bearer ${TOKEN}`)).status).toBe(404);
        } finally {
            required.mockRestore();
        }
    });

    test('takes the key as a bearer token, the scheme name in any case, and refuses anything else with 401', async () => {
        expect((await scrape(`bearer ${TOKEN}`)).status).toBe(200);
        expect((await scrape()).status).toBe(401);
        expect((await scrape(`Bearer ${TOKEN}x`)).status).toBe(401);
        expect((await scrape(`Basic ${TOKEN}`)).status).toBe(401);
        expect((await scrape(TOKEN)).status).toBe(401);
    });

    test('answers the text format, each metric with its HELP and TYPE, and the build and disk as the status has them', async () => {
        const res = await scrape(`Bearer ${TOKEN}`);
        expect(res.headers.get('content-type')).toBe('text/plain; version=0.0.4; charset=utf-8');
        const body = await res.text();
        for (const line of body.split('\n').filter((text) => text !== '' && !text.startsWith('#'))) {
            const name = present(line.split(/[ {]/)[0], 'a name');
            const type = name.endsWith('_total') ? 'counter' : 'gauge';
            expect(body).toMatch(new RegExp(`^# HELP ${name} \\S.*\n# TYPE ${name} ${type}\n${name}[ {]`, 'm'));
        }
        const all = await samples();
        expect(all.get(`eigen_build_info{version="${serverConfig.getPublicConfig().version}"}`)).toBe(1);
        const size = present(all.get('eigen_disk_size_bytes'), 'the disk size');
        const available = present(all.get('eigen_disk_available_bytes'), 'the free space');
        expect(available).toBeGreaterThan(0);
        expect(available).toBeLessThan(size);
    });

    test('tells when the last good backup was made, and whether the newest scheduled one failed or missed the bucket', async () => {
        process.env['EIGEN_BACKUPS_DIR'] = mkdtempSync(join(TEST_DATA_DIR, 'metrics-backups-'));
        const backups = async () => {
            const all = await samples();
            return [LAST_SUCCESS, 'eigen_backup_last_failed', 'eigen_backup_not_uploaded'].map((key) => all.get(key));
        };
        const write = (at: string, record: object) =>
            writeServerRecord(
                buildServerArchiveName('scheduled', 'full', new Date(at)),
                { startedAt: at, ...record },
                'bytes',
            );
        expect(await backups()).toEqual([undefined, 0, 0]);

        const goodAt = '2026-09-01T02:00:00.000Z';
        write(goodAt, { state: 'done', manifest: serverManifestOf('scheduled', goodAt, 'complete') });
        expect(await backups()).toEqual([Date.parse(goodAt) / 1000, 0, 0]);

        write('2026-09-02T02:00:00.000Z', { state: 'failed', error: 'no room' });
        expect(await backups()).toEqual([Date.parse(goodAt) / 1000, 1, 0]);

        const at = '2026-09-03T02:00:00.000Z';
        write(at, { state: 'done', upload: { state: 'failed', at, key: 'nightly/x.tar', error: 'bucket refused' } });
        expect(await backups()).toEqual([Date.parse(goodAt) / 1000, 0, 1]);
    });

    test('counts a failed web sign-in, and no good one', async () => {
        const member = await freshUser('Metrics Web');
        const rise = await riseDuring(async () => {
            expect((await signIn(member.email, 'not-the-password')).status).toBe(401);
            expect((await signIn(member.email, 'testpassword123')).status).toBe(200);
        });
        expect(rise('eigen_sign_in_failures_total{via="web"}')).toBe(1);
    });

    test.each([
        ['mail', 'dav'],
        ['dav', 'mail'],
    ] as const)('counts failures over %s, and the refusals once the failure limit is full', async (via, other) => {
        const member = await freshUser(`Metrics ${via}`);
        const rise = await riseDuring(async () => {
            for (let i = 0; i < 12; i++) await statusOf(verifyProtocolAuth(member.email, 'wrong', via));
        });
        expect(rise(`eigen_sign_in_failures_total{via="${via}"}`)).toBe(10);
        expect(rise(`eigen_sign_in_refused_total{via="${via}"}`)).toBe(2);
        expect(rise(`eigen_sign_in_failures_total{via="${other}"}`)).toBe(0);
        expect(rise(`eigen_sign_in_refused_total{via="${other}"}`)).toBe(0);
    });

    test('counts members, guests and the deactivated apart, and active members only', async () => {
        const rise = await riseDuring(async () => {
            await freshUser('Metrics Active');
            const idle = await freshUser('Metrics Idle');
            const longAgo = new Date(Date.now() - 20 * DAY_MS);
            const db = getAuthDrizzleDb();
            db.update(user).set({ lastLoginAt: longAgo }).where(eq(user.id, idle.id)).run();
            db.update(session).set({ updatedAt: longAgo }).where(eq(session.userId, idle.id)).run();
            setDeactivatedAt((await freshUser('Metrics Gone')).id, new Date());
            await createTestGuest('Metrics Guest');
            setDeactivatedAt((await createTestGuest('Metrics Gone Guest')).id, new Date());
        });
        expect(rise('eigen_users{kind="member"}')).toBe(2);
        expect(rise('eigen_users{kind="guest"}')).toBe(1);
        expect(rise('eigen_users{kind="deactivated"}')).toBe(2);
        expect(rise('eigen_active_users_7d')).toBe(1);
        expect(rise('eigen_active_users_30d')).toBe(2);
    });
});
