import { describe, expect, test } from 'bun:test';
import { RATE_LIMIT_PER_MINUTE } from '@workspace/lib/constants/rate-limit';
import type { DrivePath } from '@workspace/lib/types/drive';
import { EXPORT_SUMMARY_HEADER } from '@workspace/lib/types/drive-convert';
import { authedRequest, driveGet, driveUpload, getTestContext } from './setup';

describe('CORS', () => {
    test('a cross-origin download exposes its Content-Disposition and an export summary, so the dev client reads both', async () => {
        const ctx = await getTestContext();
        const { user } = ctx.alice;
        const root = await driveGet<DrivePath>(user.sessionToken, user.id, 'default', 'root');
        const file = await driveUpload<DrivePath>(
            user.sessionToken,
            user.id,
            'default',
            root.id,
            new File(['hello'], 'cors-download.txt', { type: 'text/plain' }),
        );
        const res = await authedRequest(user.sessionToken, `/drive/${user.id}/default/file/${file.id}/download`, {
            headers: { Origin: 'http://localhost:3001' },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('Content-Disposition')).toContain('cors-download.txt');
        expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:3001');
        const exposed = (res.headers.get('Access-Control-Expose-Headers') ?? '').toLowerCase().split(/\s*,\s*/);
        expect(exposed).toContain('content-disposition');
        expect(exposed).toContain(EXPORT_SUMMARY_HEADER.toLowerCase());
    });
});

// A 429 on the session check reads as signed out in the app, so a burst of other requests must never lock it out.
describe('The rate limit', () => {
    test('counts an ordinary request but leaves the session check to better-auth', async () => {
        const ctx = await getTestContext();
        const { user } = ctx.alice;
        const ordinary = await authedRequest(user.sessionToken, `/mail/${user.id}/mailboxes`);
        expect(ordinary.headers.get('RateLimit-Limit')).toBe(String(RATE_LIMIT_PER_MINUTE));

        const session = await authedRequest(user.sessionToken, '/auth/get-session');
        expect(session.status).toBe(200);
        expect(session.headers.get('RateLimit-Limit')).toBeNull();
    });

    test('keys on the client address, so one client at the limit leaves another one through', async () => {
        const ctx = await getTestContext();
        const { user } = ctx.alice;
        const path = `/mail/${user.id}/mailboxes`;
        // Addresses of this run's own, so a rerun in the same process meets a fresh bucket.
        const network = `2001:db8:${crypto.randomUUID().slice(0, 4)}`;
        const from = (host: number) =>
            authedRequest(user.sessionToken, path, { headers: { 'X-Real-IP': `${network}::${host}` } });

        for (let sent = 0; sent < RATE_LIMIT_PER_MINUTE; sent += 100) {
            const size = Math.min(100, RATE_LIMIT_PER_MINUTE - sent);
            const batch = await Promise.all(Array.from({ length: size }, () => from(1)));
            expect(batch.every((res) => res.status === 200)).toBe(true);
        }
        expect((await from(1)).status).toBe(429);
        expect((await from(2)).status).toBe(200);
    });
});
