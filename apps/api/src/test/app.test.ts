import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { RATE_LIMIT_PER_MINUTE } from '@workspace/lib/constants/rate-limit';
import type { DrivePath } from '@workspace/lib/types/drive';
import { EXPORT_SUMMARY_HEADER } from '@workspace/lib/types/drive-convert';
import { app } from '../app';
import { getUserByEmail } from '../lib/user';
import { davRequest } from './dav-test-helpers';
import {
    authedRequest,
    call,
    driveGet,
    driveGetList,
    driveTrash,
    driveUpload,
    getTestContext,
    listenOnPort,
    stopListening,
} from './setup';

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

const FOREIGN_ORIGIN = 'https://evil.test.eigen.is';

// A browser sends the session cookie from a page on a sibling subdomain, such as a login system's, and a form there can
// post to every route without asking CORS first.
describe('A request with the session cookie', () => {
    const refused = [
        { from: 'a page of another site', origin: FOREIGN_ORIGIN },
        { from: 'a sandboxed page', origin: 'null' },
    ];
    const accepted = [
        { from: "an app's own page", headers: { Origin: 'https://test.eigen.is' } },
        { from: 'a client that is no browser', headers: undefined },
    ];

    async function postAdminForm(headers?: Record<string, string>) {
        const { user } = (await getTestContext()).alice;
        const email = `form-${crypto.randomUUID()}@test.eigen.is`;
        const res = await authedRequest(user.sessionToken, '/settings/users', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ name: 'Form Admin', email, password: 'testpassword123', role: 'admin' }),
        });
        return { res, email };
    }

    async function postEmptyTrash(headers?: Record<string, string>) {
        const { user } = (await getTestContext()).alice;
        const { id: rootId } = await driveGet(user.sessionToken, user.id, 'default', 'root');
        const file = new File(['trash'], `${crypto.randomUUID()}.txt`, { type: 'text/plain' });
        const { id } = await driveUpload(user.sessionToken, user.id, 'default', rootId, file);
        expect((await driveTrash(user.sessionToken, user.id, 'default', [id])).status).toBe(200);
        const res = await authedRequest(user.sessionToken, `/drive/${user.id}/default/trash/empty`, {
            method: 'POST',
            headers,
        });
        const trash = await driveGetList(user.sessionToken, user.id, 'default', 'trash');
        return { res, inTrash: trash.some((path) => path.id === id) };
    }

    test.each(refused)('from $from makes no admin and empties no trash', async ({ origin }) => {
        const admin = await postAdminForm({ Origin: origin });
        expect(admin.res.status).toBe(403);
        expect(await admin.res.text()).toBe('Only a page of this server may do this');
        expect(await getUserByEmail(admin.email)).toBeNull();

        const trash = await postEmptyTrash({ Origin: origin });
        expect(trash.res.status).toBe(403);
        expect(await trash.res.text()).toBe('Only a page of this server may do this');
        expect(trash.inTrash).toBe(true);
    });

    test.each(accepted)('from $from makes the admin and empties the trash', async ({ headers }) => {
        const admin = await postAdminForm(headers);
        expect(admin.res.status).toBe(200);
        expect(await getUserByEmail(admin.email)).not.toBeNull();

        const trash = await postEmptyTrash(headers);
        expect(trash.res.status).toBe(200);
        expect(trash.inTrash).toBe(false);
    });

    test('from a page of another site still reads, but CORS keeps the answer from the page', async () => {
        const { user } = (await getTestContext()).alice;
        const res = await authedRequest(user.sessionToken, `/drive/${user.id}/default/root`, {
            headers: { Origin: FOREIGN_ORIGIN },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    });
});

// The code would be one the page's maker asked for, so the visitor would go on in an account its maker can open too.
test('a page of another site cannot sign a visitor in as its own guest', async () => {
    const email = `visitor-${crypto.randomUUID()}@example.com`;
    for (const [path, fields] of [
        ['/guest-auth/request-otp', { email }],
        ['/guest-auth/verify-otp', { email, otp: '000000' }],
    ] as const) {
        const res = await app.handle(
            new Request(`http://localhost${path}`, {
                method: 'POST',
                headers: { Origin: FOREIGN_ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams(fields),
            }),
        );
        expect({ path, status: res.status }).toEqual({ path, status: 403 });
        expect(await res.text()).toBe('Only a page of this server may do this');
    }
});

test('a WebDAV client that names an origin of its own writes with its password', async () => {
    const { user } = (await getTestContext()).alice;
    const href = `/webdav/${user.id}/default/origin-${crypto.randomUUID()}.txt`;
    const put = await davRequest('PUT', href, {
        email: user.email,
        headers: { Origin: FOREIGN_ORIGIN },
        body: 'written',
    });
    expect(put.status).toBe(201);
    expect(await (await davRequest('GET', href, { email: user.email })).text()).toBe('written');
});

// Needs a real listening server, since only that upgrades a request.
describe('A WebSocket', () => {
    let port: number | undefined;

    beforeAll(() => {
        port = listenOnPort();
    });

    afterAll(async () => {
        await stopListening();
    });

    test.each([
        { from: "an app's own page", origin: 'http://localhost:3001', opens: true },
        { from: 'a client that is no browser', origin: undefined, opens: true },
        { from: 'a page of another site', origin: FOREIGN_ORIGIN, opens: false },
        { from: 'a sandboxed page', origin: 'null', opens: false },
    ])('asked for by $from opens: $opens', async ({ origin, opens }) => {
        const { user } = (await getTestContext()).alice;
        const cookie = `better-auth.session_token=${user.sessionToken}`;
        // Bun's WebSocket takes headers, which the DOM type the compiler sees does not know. The document need not
        // exist: its check comes after the upgrade.
        const ws: WebSocket = Reflect.construct(WebSocket, [
            `ws://localhost:${port}/ws/collab/${user.id}/default/${crypto.randomUUID()}`,
            { headers: origin === undefined ? { cookie } : { cookie, origin } },
        ]);
        const opened = await new Promise<boolean>((resolve) => {
            ws.onopen = () => resolve(true);
            ws.onclose = () => resolve(false);
        });
        ws.close();
        expect(opened).toBe(opens);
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

    test('leaves out the event stream, but no other path that ends in /events', async () => {
        const { user } = (await getTestContext()).alice;
        const stream = await authedRequest(user.sessionToken, `/sse/${user.id}/events`);
        await stream.body?.cancel();
        expect(stream.status).toBe(200);
        expect(stream.headers.get('RateLimit-Limit')).toBeNull();

        const root = await driveGet(user.sessionToken, user.id, 'default', 'root');
        const file = new File(['hello'], `${crypto.randomUUID()}.txt`, { type: 'text/plain' });
        const { id } = await driveUpload(user.sessionToken, user.id, 'default', root.id, file);
        const embed = await authedRequest(user.sessionToken, `/drive/${user.id}/default/file/${id}/embed/events`);
        expect(embed.status).toBe(200);
        expect(embed.headers.get('RateLimit-Limit')).toBe(String(RATE_LIMIT_PER_MINUTE));

        // The limit counts a request before its body is checked, so an empty one will do.
        const calendar = await call(user, 'POST', `/calendar/${user.id}/calendars/any/events`, {});
        expect(calendar.status).toBe(422);
        expect(calendar.headers.get('RateLimit-Limit')).toBe(String(RATE_LIMIT_PER_MINUTE));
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
