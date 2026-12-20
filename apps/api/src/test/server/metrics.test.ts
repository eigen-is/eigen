import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { session, user } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { statusOf } from '../rejection-test-helpers';
import { app, createTestGuest, freshUser, getTestContext } from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';

const TOKEN = 'metrics-test-token';
const DAY_MS = 24 * 60 * 60 * 1000;

function scrape(authorization?: string, ip = '10.70.0.1'): Promise<Response> {
    const headers = new Headers({ 'X-Real-IP': ip });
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

function sample(all: Map<string, number>, key: string): number {
    const value = all.get(key);
    if (value === undefined) throw new Error(`No sample ${key}`);
    return value;
}

describe('GET /metrics', () => {
    restoreEnvAfterEach(['EIGEN_METRICS_TOKEN', 'EIGEN_BACKUPS_DIR']);

    beforeAll(async () => {
        await getTestContext();
    });

    test('is off without a key, an empty 404 as for an unknown path', async () => {
        delete process.env['EIGEN_METRICS_TOKEN'];
        const off = await scrape(`Bearer ${TOKEN}`);
        expect(off.status).toBe(404);
        expect(await off.text()).toBe('');
        process.env['EIGEN_METRICS_TOKEN'] = '';
        expect((await scrape(`Bearer ${TOKEN}`)).status).toBe(404);
    });

    test('takes the scheme name in any case', async () => {
        process.env['EIGEN_METRICS_TOKEN'] = TOKEN;
        expect((await scrape(`bearer ${TOKEN}`)).status).toBe(200);
        expect((await scrape(`BEARER ${TOKEN}`)).status).toBe(200);
    });

    test('refuses a missing or wrong token with 401', async () => {
        process.env['EIGEN_METRICS_TOKEN'] = TOKEN;
        expect((await scrape()).status).toBe(401);
        expect((await scrape('Bearer ')).status).toBe(401);
        expect((await scrape(`Bearer ${TOKEN}x`)).status).toBe(401);
        expect((await scrape(`Basic ${TOKEN}`)).status).toBe(401);
        expect((await scrape(TOKEN)).status).toBe(401);
    });

    test('answers every metric in the text format, with HELP and TYPE', async () => {
        process.env['EIGEN_METRICS_TOKEN'] = TOKEN;
        const res = await scrape(`Bearer ${TOKEN}`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/plain; version=0.0.4; charset=utf-8');
        const body = await res.text();
        const types: [string, string][] = [
            ['eigen_build_info', 'gauge'],
            ['eigen_backup_last_failed', 'gauge'],
            ['eigen_backup_not_uploaded', 'gauge'],
            ['eigen_disk_available_bytes', 'gauge'],
            ['eigen_disk_size_bytes', 'gauge'],
            ['eigen_users', 'gauge'],
            ['eigen_active_users_7d', 'gauge'],
            ['eigen_active_users_30d', 'gauge'],
            ['eigen_sign_in_failures_total', 'counter'],
            ['eigen_sign_in_refused_total', 'counter'],
        ];
        for (const [name, type] of types) {
            expect(body).toMatch(new RegExp(`^# HELP ${name} \\S`, 'm'));
            expect(body).toContain(`\n# TYPE ${name} ${type}\n`);
        }
        const all = await samples();
        expect([...all.keys()].find((key) => key.startsWith('eigen_build_info{version="'))).toBeString();
        for (const key of [
            'eigen_users{kind="member"}',
            'eigen_users{kind="guest"}',
            'eigen_users{kind="deactivated"}',
            'eigen_sign_in_failures_total{via="web"}',
            'eigen_sign_in_failures_total{via="mail"}',
            'eigen_sign_in_failures_total{via="dav"}',
            'eigen_sign_in_refused_total{via="mail"}',
            'eigen_sign_in_refused_total{via="dav"}',
        ]) {
            expect(all.has(key)).toBe(true);
        }
        expect(sample(all, 'eigen_disk_size_bytes')).toBeGreaterThan(0);
    });

    test('leaves out the last good backup until there is one', async () => {
        process.env['EIGEN_METRICS_TOKEN'] = TOKEN;
        process.env['EIGEN_BACKUPS_DIR'] = mkdtempSync(join(tmpdir(), 'eigen-metrics-backups-'));
        const body = await (await scrape(`Bearer ${TOKEN}`)).text();
        expect(body).not.toContain('eigen_backup_last_success_timestamp_seconds');
        const all = await samples();
        expect(sample(all, 'eigen_backup_last_failed')).toBe(0);
        expect(sample(all, 'eigen_backup_not_uploaded')).toBe(0);
    });

    test('counts a failed web sign-in', async () => {
        process.env['EIGEN_METRICS_TOKEN'] = TOKEN;
        const member = await freshUser('Metrics Web');
        const before = sample(await samples(), 'eigen_sign_in_failures_total{via="web"}');
        const res = await app.handle(
            new Request('http://localhost/auth/sign-in/email', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Real-IP': '10.70.1.1' },
                body: JSON.stringify({ email: member.email, password: 'not-the-password' }),
            }),
        );
        expect(res.status).toBe(401);
        expect(sample(await samples(), 'eigen_sign_in_failures_total{via="web"}')).toBe(before + 1);
    });

    test('counts DAV failures, and the refusals once the failure limit is full', async () => {
        process.env['EIGEN_METRICS_TOKEN'] = TOKEN;
        const { verifyProtocolAuth } = await import('../../lib/auth/protocol-auth');
        const member = await freshUser('Metrics Dav');
        const before = await samples();
        const statuses: number[] = [];
        for (let i = 0; i < 12; i++) statuses.push(await statusOf(verifyProtocolAuth(member.email, 'wrong', 'dav')));
        expect(statuses.filter((status) => status === 401)).toHaveLength(10);
        expect(statuses.filter((status) => status === 429)).toHaveLength(2);
        const after = await samples();
        const rise = (key: string) => sample(after, key) - sample(before, key);
        expect(rise('eigen_sign_in_failures_total{via="dav"}')).toBe(10);
        expect(rise('eigen_sign_in_refused_total{via="dav"}')).toBe(2);
        expect(rise('eigen_sign_in_failures_total{via="mail"}')).toBe(0);
        expect(rise('eigen_sign_in_refused_total{via="mail"}')).toBe(0);
    });

    test('counts members, guests and the deactivated apart, and active members only', async () => {
        process.env['EIGEN_METRICS_TOKEN'] = TOKEN;
        const before = await samples();
        await freshUser('Metrics Active');
        const idle = await freshUser('Metrics Idle');
        const longAgo = new Date(Date.now() - 20 * DAY_MS);
        const db = getAuthDrizzleDb();
        db.update(user).set({ lastLoginAt: longAgo }).where(eq(user.id, idle.id)).run();
        db.update(session).set({ updatedAt: longAgo }).where(eq(session.userId, idle.id)).run();
        setDeactivatedAt((await freshUser('Metrics Gone')).id, new Date());
        await createTestGuest('Metrics Guest');
        setDeactivatedAt((await createTestGuest('Metrics Gone Guest')).id, new Date());
        const after = await samples();
        const rise = (key: string) => sample(after, key) - sample(before, key);
        expect(rise('eigen_users{kind="member"}')).toBe(2);
        expect(rise('eigen_users{kind="guest"}')).toBe(1);
        expect(rise('eigen_users{kind="deactivated"}')).toBe(2);
        expect(rise('eigen_active_users_7d')).toBe(1);
        expect(rise('eigen_active_users_30d')).toBe(2);
    });
});
