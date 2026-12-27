import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { connect } from 'node:net';
import { join } from 'node:path';
import { RATE_LIMIT_PER_MINUTE } from '@workspace/lib/constants/rate-limit';
import { isRecord } from '@workspace/lib/guards';
import type { DrivePath } from '@workspace/lib/types/drive';
import { EXPORT_SUMMARY_HEADER } from '@workspace/lib/types/drive-convert';
import { app } from '../app';
import { getHome } from '../lib/home';
import { getUserByEmail } from '../lib/user';
import { davAuth, davRequest } from './dav-test-helpers';
import type { FakeS3Mount } from './fault-storage-helpers';
import { createFakeS3Mount, removeFakeS3Mount } from './fault-storage-helpers';
import { seedFile } from './mount-test-helpers';
import type { TestUser } from './setup';
import { authedRequest, call, driveGet, driveUpload, getTestContext, listenOnPort, stopListening } from './setup';
import { TEST_DATA_DIR } from './test-env';
import { eventually } from './wait-test-helpers';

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
const REFUSAL = 'Only a page of this server may do this';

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

    test.each(refused)('from $from makes no admin', async ({ origin }) => {
        const admin = await postAdminForm({ Origin: origin });
        expect(admin.res.status).toBe(403);
        expect(await admin.res.text()).toBe(REFUSAL);
        expect(await getUserByEmail(admin.email)).toBeNull();
    });

    test.each(accepted)('from $from makes the admin', async ({ headers }) => {
        const admin = await postAdminForm(headers);
        expect(admin.res.status).toBe(200);
        expect(await getUserByEmail(admin.email)).not.toBeNull();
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

// The page's maker asked for the code, so the visitor would work in an account its maker can open too.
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
        expect(await res.text()).toBe(REFUSAL);
    }
});

test('a WebDAV client that names an origin of its own writes with its app password', async () => {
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

// A plugin's own onError takes the app's away from every route registered before it, so an unexpected error there
// would answer its raw message and go unlogged. The app's handler is the last error hook of the route registered last;
// CORS answers a preflight itself.
test("every route answers its errors through the app's handler", () => {
    const errorHooks = (path: string, method: string) =>
        app.routes
            .find((route) => route.path === path && route.method === method)
            ?.hooks.error?.map((hook: unknown) => (isRecord(hook) ? hook['fn'] : hook)) ?? [];
    const appHandler = errorHooks('/health', 'GET').at(-1);
    const without = app.routes
        .filter((route) => route.method !== 'OPTIONS' && !errorHooks(route.path, route.method).includes(appHandler))
        .map((route) => `${route.method} ${route.path}`);
    expect(appHandler).toBeFunction();
    expect(without).toEqual([]);
});

describe('The size of a body', () => {
    const MIB = 1024 * 1024;
    // The check reads the headers alone, so the bodies themselves stay small.
    const send = (method: string, path: string, headers: Record<string, string>) =>
        app.handle(new Request(`http://localhost${path}`, { method, headers, body: '{}' }));
    const sized = (bytes: number) => ({ 'Content-Length': String(bytes) });
    const CHUNKED = { 'Transfer-Encoding': 'chunked' };

    test.each([
        ['a route behind a login', 'POST', '/users/lookup', 'application/json'],
        ['a public route', 'POST', '/p/users', 'application/json'],
        ["better-auth's sign-in", 'POST', '/auth/sign-in/email', 'application/json'],
        ['a form', 'POST', '/users/lookup', 'multipart/form-data; boundary=b'],
        ['a made-up type Elysia reads as JSON', 'POST', '/users/lookup', 'application/jfoo'],
        [
            "a mailbox named after the local mail server's route",
            'PUT',
            '/mail/deliver/message/draft',
            'application/json',
        ],
    ])('over 1 MiB takes a login before it is read: %s', async (_name, method, path, type) => {
        const statusOfBody = async (size: Record<string, string>) =>
            (await send(method, path, { ...size, 'Content-Type': type })).status;
        expect([401, 411, 413]).not.toContain(await statusOfBody(sized(MIB)));
        expect(await statusOfBody(sized(MIB + 1))).toBe(401);
        expect(await statusOfBody(sized(32 * MIB + 1))).toBe(413);
        expect(await statusOfBody(CHUNKED)).toBe(411);
    });

    test('is up to 32 MiB for someone signed in', async () => {
        const { user } = (await getTestContext()).alice;
        const lookup = async (bytes: number) =>
            (
                await authedRequest(user.sessionToken, '/users/lookup', {
                    method: 'POST',
                    headers: { ...sized(bytes), 'Content-Type': 'application/json' },
                    body: '{}',
                })
            ).status;
        // Past the check, the route's own schema refuses the empty body.
        expect(await lookup(32 * MIB)).toBe(422);
        expect(await lookup(32 * MIB + 1)).toBe(413);
    });

    test.each([
        ['POST', '/drive/owner/default/file/folder'],
        ['POST', '/drive/owner/default/file/document/import?format=docx&mode=insert'],
        ['POST', '/mail/owner/message/draft/attachment'],
        ['POST', '/admin/backup/artifacts?name=a'],
        ['PUT', '/webdav/owner/default/big.json'],
        ['PUT', '/dav/calendars/owner/calendar/event.ics'],
        ['PROPFIND', '/dav'],
    ])('is left to a route that reads its own, behind its login check: %s %s', async (method, path) => {
        const res = await send(method, path, { ...CHUNKED, 'Content-Type': 'application/json' });
        expect(res.status).toBe(401);
        const large = await send(method, path, { ...sized(32 * MIB + 1), 'Content-Type': 'application/json' });
        expect(large.status).toBe(401);
    });

    // Only a raw socket sends such a path: fetch and app.handle() resolve it first.
    test.each(['/editor/%2e%2e/dav/x/content', '/editor/../dav/x/content'])(
        'is not judged by another route than the one that runs: %s',
        async (path) => {
            const { promise, resolve } = Promise.withResolvers<string>();
            const socket = connect(listenOnPort(), '127.0.0.1');
            try {
                socket.on('data', (data) => resolve(data.toString().split('\r\n')[0]));
                socket.write(
                    `PUT ${path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{"a":\r\n0\r\n\r\n`,
                );
                // The editor route would answer 400: it parses the body before its login check.
                expect(await promise).toBe('HTTP/1.1 404 Not Found');
            } finally {
                socket.destroy();
                await stopListening();
            }
        },
    );

    test('is not checked on a mail from the local mail server, whose own limit is 25 MB', async () => {
        const res = await send('POST', '/mail/deliver/nobody@test.eigen.is', sized(25 * MIB));
        expect([401, 411, 413]).not.toContain(res.status);
    });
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
    ])('from $from: opens is $opens', async ({ origin, opens }) => {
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

// Over a socket, as only Bun's server leaves the body out of the answer.
describe('A HEAD', () => {
    let user: TestUser;
    let s3: FakeS3Mount;
    let port: number;

    beforeAll(async () => {
        user = (await getTestContext()).alice.user;
        const id = `head-s3-${crypto.randomUUID()}`;
        s3 = await createFakeS3Mount(await getHome(user.id), join(TEST_DATA_DIR, id), id);
        port = listenOnPort();
    });

    afterAll(async () => {
        await stopListening();
        await removeFakeS3Mount(s3);
    });

    const head = async (path: string) =>
        fetch(`http://localhost:${port}${path}`, {
            method: 'HEAD',
            headers: {
                Authorization: await davAuth(user.email),
                cookie: `better-auth.session_token=${user.sessionToken}`,
            },
        });

    test('of /health answers its status and length', async () => {
        const res = await head('/health');
        expect(res.status).toBe(200);
        expect(res.headers.get('Content-Length')).toBe('2');
    });

    test('of the event stream answers and leaves no listener', async () => {
        const home = await getHome(user.id);
        const subscribe = spyOn(home, 'subscribeSSE');
        const unsubscribe = spyOn(home, 'unsubscribeSSE');
        try {
            const res = await head(`/sse/${user.id}/events`);
            expect(res.status).toBe(200);
            expect(res.headers.get('Content-Type')).toContain('text/event-stream');
            expect(subscribe).toHaveBeenCalledTimes(1);
            await eventually(() => unsubscribe.mock.calls.length > 0, 'the listener to go');
            expect(unsubscribe.mock.calls).toEqual(subscribe.mock.calls);
        } finally {
            subscribe.mockRestore();
            unsubscribe.mockRestore();
        }
    });

    test.each([
        ["Drive's download", (mountId: string, id: string) => `/drive/${user.id}/${mountId}/file/${id}/download`],
        ['WebDAV', (mountId: string, _id: string, name: string) => `/webdav/${user.id}/${mountId}/${name}`],
    ])('of a file through %s names its length and does not wait for its body', async (_, pathOf) => {
        const name = `${crypto.randomUUID()}.bin`;
        const bytes = new Uint8Array(256 * 1024);
        const root = await driveGet(user.sessionToken, user.id, 'default', 'root');
        const local = await driveUpload(user.sessionToken, user.id, 'default', root.id, new File([bytes], name));
        const res = await head(pathOf('default', local.id, name));
        expect(res.status).toBe(200);
        expect(res.headers.get('Content-Length')).toBe(String(bytes.length));

        const s3Root = await s3.mount.getRootFolder();
        const stalled = await seedFile(s3.mount, s3Root.id, name, 'application/octet-stream', bytes.length, bytes);
        s3.fake.faults.set(await s3.mount.getStorageKey(stalled), 'stall-body');
        expect((await head(pathOf(s3.mount.id, stalled, name))).status).toBe(200);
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

    test('a refused request earns no extra ones', async () => {
        const { user } = (await getTestContext()).alice;
        const address = { 'X-Real-IP': `2001:db8:${crypto.randomUUID().slice(0, 4)}::1` };
        const remaining = async () => {
            const res = await authedRequest(user.sessionToken, `/mail/${user.id}/mailboxes`, { headers: address });
            return Number(res.headers.get('RateLimit-Remaining'));
        };
        const before = await remaining();
        for (let sent = 0; sent < 3; sent++) {
            const foreign = await app.handle(
                new Request('http://localhost/guest-auth/request-otp', {
                    method: 'POST',
                    headers: { ...address, Origin: FOREIGN_ORIGIN },
                }),
            );
            expect(foreign.status).toBe(403);
            const signedOut = await app.handle(
                new Request(`http://localhost/sse/${user.id}/events`, { headers: address }),
            );
            expect(signedOut.status).toBe(401);
        }
        expect(await remaining()).toBe(before - 1);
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
