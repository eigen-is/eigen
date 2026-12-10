// The in-process API that API test files drive: the app booted once per worker behind ensureServer(), the seeded
// users of getTestContext(), and request helpers such as authedRequest and the drive calls. It also holds the waits
// for work that lands after a call answers, such as eventually and collectSSE.

// test-env sets EIGEN_DATA_ROOT before the app/auth imports below open their SQLite files. Keep it first.
import './test-env';
import { Database } from 'bun:sqlite';
import { afterAll, expect } from 'bun:test';
import { treaty } from '@elysiajs/eden';
import { reviveTimestamp } from '@workspace/lib/revive-timestamp';
import type { OrgTeam } from '@workspace/lib/types/admin';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { DraftUpdateOptions, EmailDraft } from '@workspace/lib/types/mail';
import type { MountInfo } from '@workspace/lib/types/mount';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { ServerStorageType } from '@workspace/lib/types/settings';
import type { SSEvent } from '@workspace/lib/types/sse';
import type { Snapshot } from '@workspace/lib/types/versioning';
import { app } from '../app';
import { auth } from '../lib/auth/auth';
import { createGuestUser, signInWithScopedPassword } from '../lib/auth/guest-auth';
import { getServerSettings, updateServerSettings } from '../lib/config/server-settings';
import { getHome } from '../lib/home';
import { drainHomeDeliveries } from '../lib/home/home-relay';
import { createSetupToken } from '../lib/setup/setup-token';
import { TEST_DATA_DIR } from './test-env';

type App = typeof app;

// ./eigen setup sets DOMAIN; setup and every address here derive from it.
process.env['DOMAIN'] = 'test.eigen.is';

// app.handle() takes a request off no socket, so it has no peer and the localhost-only routes refuse it. The app gets
// a server whose requestIP() answers loopback, the way the local MTA's requests arrive.
export const testServer = Bun.serve({ port: 0, fetch: () => new Response('') });
testServer.requestIP = () => ({ address: '127.0.0.1', family: 'IPv4', port: 0 });
app.server = testServer;
afterAll(() => testServer.stop(true));

// A file that needs a real socket, such as for a WebSocket, listens with listenOnPort() and calls stopListening() in
// its afterAll. Elysia's stop() leaves app.server null, and a later file in the same process would get 403 from every
// localhost-only route, so stopListening() puts the loopback server back.
export function listenOnPort(): number {
    const server = app.listen(0).server;
    if (!server?.port) throw new Error('the app did not start listening');
    // app.handle() still sends requests while the app listens, and they have no peer on this listener either.
    server.requestIP = testServer.requestIP;
    return server.port;
}

export async function stopListening(): Promise<void> {
    await app.stop();
    app.server = testServer;
}

// Runs the setup wizard exactly once per worker process. No top-level await: under `bun test --parallel`
// (which implies `--isolate`), a suspended setup module is observed mid-evaluation by the importing test
// file, so its exports must be defined synchronously and the server booted lazily behind this gate.
let serverReady: Promise<void> | null = null;
export function ensureServer(): Promise<void> {
    if (!serverReady) serverReady = bootServer();
    return serverReady;
}
async function bootServer(): Promise<void> {
    const setupResponse = await app.handle(
        new Request('http://localhost/setup/complete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                setupToken: createSetupToken(),
                orgName: 'Test Organization',
                storageType: 'local-id',
                adminUsername: 'alice',
                adminPassword: 'testpassword123',
                adminName: 'Alice Test',
            }),
        }),
    );
    if (!setupResponse.ok) {
        throw new Error(`Setup failed (${setupResponse.status}): ${await setupResponse.text()}`);
    }
}

export type SSECollector = {
    events: SSEvent[];
    next: (match: (event: SSEvent) => boolean) => Promise<void>;
    stop: () => void;
};

// In-process SSE listener: subscribes to a user's Home broadcast stream (opening the Home if needed)
// and collects every event until stop() is called. Resolves once subscribed, so nothing broadcast
// after the await is missed. next() resolves on the first matching event, already collected or still to
// come, so a test can wait for what an open tab hears instead of polling a route on a time budget.
export async function collectSSE(userId: string): Promise<SSECollector> {
    const events: SSEvent[] = [];
    const waiters = new Set<{ match: (event: SSEvent) => boolean; resolve: () => void }>();
    const listener = (event: SSEvent) => {
        events.push(event);
        for (const waiter of waiters) {
            if (!waiter.match(event)) continue;
            waiters.delete(waiter);
            waiter.resolve();
        }
    };
    const home = await getHome(userId);
    home.subscribeSSE(listener);
    const next = (match: (event: SSEvent) => boolean): Promise<void> =>
        events.some(match) ? Promise.resolve() : new Promise((resolve) => waiters.add({ match, resolve }));
    return { events, next, stop: () => home.unsubscribeSSE(listener) };
}

export type TestUser = {
    id: string;
    email: string;
    name: string;
    sessionToken: string;
};

export type TestContext = {
    alice: { user: TestUser; api: ReturnType<typeof treaty<App>> };
    bob: { user: TestUser; api: ReturnType<typeof treaty<App>> };
    charlie: { user: TestUser; api: ReturnType<typeof treaty<App>> };
    app: App;
};

let context: TestContext | null = null;

export function extractSessionToken(headers: Headers): string {
    const setCookie = headers.get('set-cookie') ?? '';
    const match = setCookie.match(/better-auth\.session_token=([^;]+)/);
    if (!match) throw new Error(`Session token not found in set-cookie header: ${setCookie}`);
    return match[1];
}

function createAuthenticatedClient(sessionToken: string) {
    return treaty<App>(app, {
        headers: {
            cookie: `better-auth.session_token=${sessionToken}`,
        },
    });
}

export async function createTestUser(email: string, password: string, name: string): Promise<TestUser> {
    let userId: string;
    let userName: string;

    try {
        const signUp = await auth.api.signUpEmail({
            body: { email, password, name },
        });
        userId = signUp.user.id;
        userName = signUp.user.name;
    } catch {
        const existing = await auth.api.signInEmail({ body: { email, password } });
        userId = existing.user.id;
        userName = existing.user.name;
    }

    const signIn = await auth.api.signInEmail({
        returnHeaders: true,
        body: { email, password },
    });

    const sessionToken = extractSessionToken(signIn.headers);

    return {
        id: userId,
        email,
        name: userName,
        sessionToken,
    };
}

// A fresh user whose Home opened while the server's default mount storage was `storageType`.
export async function createTestUserOnStorage(storageType: ServerStorageType, name: string): Promise<TestUser> {
    await ensureServer();
    const before = getServerSettings().defaults.mount.storageType;
    await updateServerSettings({ defaults: { mount: { storageType } } });
    try {
        const slug = name.toLowerCase().replaceAll(' ', '-');
        const user = await createTestUser(`${slug}-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', name);
        await getHome(user.id);
        return user;
    } finally {
        await updateServerSettings({ defaults: { mount: { storageType: before } } });
    }
}

// A signed-in guest on an external address, made and signed in as a right emailed code does it. Its name is the
// local part of the address, as for every guest.
export async function createTestGuest(name: string): Promise<TestUser> {
    const email = `${name.toLowerCase().replaceAll(' ', '-')}-${crypto.randomUUID()}@external.com`;
    const guest = await createGuestUser(email);
    const signIn = await signInWithScopedPassword('guest', guest.id, email);
    return { id: guest.id, email, name: guest.name, sessionToken: extractSessionToken(signIn.headers) };
}

export async function signsIn(email: string, password: string): Promise<boolean> {
    try {
        await auth.api.signInEmail({ body: { email, password } });
        return true;
    } catch {
        return false;
    }
}

export async function sessionIdOf(sessionToken: string): Promise<string> {
    const session = await auth.api.getSession({
        headers: new Headers({ cookie: `better-auth.session_token=${sessionToken}` }),
    });
    if (!session) throw new Error('the token has no session');
    return session.session.id;
}

export async function hasSession(sessionToken: string): Promise<boolean> {
    const session = await auth.api.getSession({
        headers: new Headers({ cookie: `better-auth.session_token=${sessionToken}` }),
    });
    return session !== null;
}

export async function getTestContext(): Promise<TestContext> {
    if (context) return context;
    await ensureServer();

    const alice = await createTestUser('alice@test.eigen.is', 'testpassword123', 'Alice Test');
    const bob = await createTestUser('bob@test.eigen.is', 'testpassword123', 'Bob Test');
    const charlie = await createTestUser('charlie@test.eigen.is', 'testpassword123', 'Charlie Test');

    context = {
        alice: {
            user: alice,
            api: createAuthenticatedClient(alice.sessionToken),
        },
        bob: {
            user: bob,
            api: createAuthenticatedClient(bob.sessionToken),
        },
        charlie: {
            user: charlie,
            api: createAuthenticatedClient(charlie.sessionToken),
        },
        app,
    };

    return context;
}

export async function authedRequest(sessionToken: string, path: string, options?: RequestInit): Promise<Response> {
    await ensureServer();
    // Delivery to other homes runs after the call answers, so a cross-user assertion waits for it here, as a real
    // client's refetch after its SSE event would.
    await drainHomeDeliveries();
    return app.handle(
        new Request(`http://localhost${path}`, {
            ...options,
            headers: {
                ...options?.headers,
                cookie: `better-auth.session_token=${sessionToken}`,
            },
        }),
    );
}

// A JSON request as `user`, for a test that drives routes by method and path.
export function call(user: TestUser, method: string, path: string, body?: object): Promise<Response> {
    return authedRequest(user.sessionToken, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
    });
}

// A mail domain no other test has used.
export function newDomain(): string {
    return `acme-${crypto.randomUUID()}.com`;
}

// The server-wide upload bound every 413 test drives. Server settings are global, so
// a test that lowers it must restore 35 (the seeded default) in a finally block.
export async function setMaxUploadSizeMB(sessionToken: string, mb: number): Promise<void> {
    const res = await authedRequest(sessionToken, '/settings/server', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quotas: { maxUploadSizeMB: mb } }),
    });
    expect(res.status).toBe(200);
}

export async function assertJson<T>(res: Response, expectedStatus = 200): Promise<T> {
    expect(res.status).toBe(expectedStatus);
    return (await res.json()) as T;
}

// A value the test's own setup guarantees, such as a row it just wrote; throws naming `what` when it is missing.
export function present<T>(value: T | null | undefined, what: string): T {
    if (value === null || value === undefined) throw new Error(`Expected ${what}`);
    return value;
}

// assertJson for a body that carries a Date: parsed with the treaty's reviver, so a timestamp is a Date as its type says.
export async function assertRevivedJson<T>(res: Response, expectedStatus = 200): Promise<T> {
    expect(res.status).toBe(expectedStatus);
    return JSON.parse(await res.text(), reviveTimestamp);
}

export function findOrFail<T>(arr: T[], pred: (t: T) => boolean, msg?: string): T {
    const result = arr.find(pred);
    if (result === undefined) throw new Error(msg ?? 'Item not found in array');
    return result;
}

// A cross-home fan-out (an invitation, a share) lands a moment after the call that triggered it answers: the receiving
// Home writes its own file. So does background work, such as a preview regeneration served stale. Poll for what it
// promises rather than reading once or sleeping a guess; work that spawns a child (a document transform) gets a longer
// budget, and `diagnostics`, such as the child's log, goes into the error.
export async function eventually<T>(
    read: () => Promise<T | undefined>,
    what = 'the expected state',
    timeoutMs = 2_000,
    diagnostics?: () => string,
): Promise<T> {
    // A timer, not a clock read: a test may hold Date still with setSystemTime while it waits.
    let expired = false;
    const deadline = setTimeout(() => {
        expired = true;
    }, timeoutMs);
    try {
        for (;;) {
            const found = await read();
            if (found !== undefined) return found;
            if (expired) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
    } finally {
        clearTimeout(deadline);
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}${diagnostics ? `:\n${diagnostics()}` : ''}`);
}

// The error a promise rejects with, for one that settles after an event-loop turn, such as a backup or a restore.
// Handed such a promise, `expect(...).rejects` sleeps until the next timer fires, often past the test's timeout.
export async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
    const outcome = await promise.then(
        () => undefined,
        (error: unknown) => error,
    );
    if (!(outcome instanceof Error)) throw new Error(`Expected a rejection with an Error, got ${String(outcome)}`);
    return outcome;
}

// Counts event-loop turns with a setImmediate chain rather than time, so a slow disk or a busy machine changes nothing.
export function countLoopTurns(): { read: () => number; stop: () => void } {
    let turns = 0;
    let running = true;
    const turn = () => {
        if (!running) return;
        turns++;
        setImmediate(turn);
    };
    setImmediate(turn);
    return {
        read: () => turns,
        stop: () => {
            running = false;
        },
    };
}

// The longest wait between two event-loop turns so far, the one still open included, from a setImmediate chain.
export function longestLoopGap(): { read: () => number; stop: () => void } {
    let longest = 0;
    let lastTurnAt = performance.now();
    let running = true;
    const turn = () => {
        if (!running) return;
        const now = performance.now();
        longest = Math.max(longest, now - lastTurnAt);
        lastTurnAt = now;
        setImmediate(turn);
    };
    setImmediate(turn);
    return {
        read: () => Math.max(longest, performance.now() - lastTurnAt),
        stop: () => {
            running = false;
        },
    };
}

export function driveUrl(ownerId: string, mountId: string, ...parts: string[]) {
    return `/drive/${ownerId}/${mountId}/${parts.join('/')}`;
}

export async function driveGet<T = DrivePath>(
    token: string,
    ownerId: string,
    mountId: string,
    ...parts: string[]
): Promise<T> {
    const res = await authedRequest(token, driveUrl(ownerId, mountId, ...parts));
    return res.status !== 200 ? ([] as T) : ((await res.json()) as T);
}

export async function listVersions(
    token: string,
    ownerId: string,
    mountId: string,
    pathId: string,
): Promise<Snapshot[]> {
    return driveGet<Snapshot[]>(token, ownerId, mountId, `file/${pathId}/versions`);
}

export async function restoreVersion(
    token: string,
    ownerId: string,
    mountId: string,
    pathId: string,
    snapshotName: string,
): Promise<void> {
    const res = await authedRequest(
        token,
        `/drive/${ownerId}/${mountId}/file/${pathId}/versions/${encodeURIComponent(snapshotName)}/restore`,
        { method: 'POST' },
    );
    if (res.status !== 200) throw new Error(`restoreVersion failed: ${res.status} ${await res.text()}`);
}

export type PermissionResult = { canRead: boolean; canWrite: boolean };

export function driveGetList(
    token: string,
    ownerId: string,
    mountId: string,
    ...parts: string[]
): Promise<DrivePath[]> {
    return driveGet<DrivePath[]>(token, ownerId, mountId, ...parts);
}

export function driveGetPermission(
    token: string,
    ownerId: string,
    mountId: string,
    pathId: string,
): Promise<PermissionResult> {
    return driveGet<PermissionResult>(token, ownerId, mountId, `path/${pathId}/permissions`);
}

export async function drivePost<T = DrivePath>(
    token: string,
    ownerId: string,
    mountId: string,
    path: string,
    body: Record<string, unknown>,
): Promise<T> {
    const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return res.json() as Promise<T>;
}

export async function drivePut<T = { success: boolean }>(
    token: string,
    ownerId: string,
    mountId: string,
    path: string,
    body: Record<string, unknown>,
): Promise<T> {
    const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/${path}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return res.json() as Promise<T>;
}

export async function driveDelete<T = { success: boolean }>(
    token: string,
    ownerId: string,
    mountId: string,
    path: string,
): Promise<T> {
    const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/${path}`, { method: 'DELETE' });
    return res.json() as Promise<T>;
}

// Drive's bulk routes, each a list of ids in one request.
function sendPathIds(token: string, path: string, method: string, body: Record<string, unknown>): Promise<Response> {
    return authedRequest(token, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

export function driveMove(token: string, ownerId: string, mountId: string, ids: string[], targetParentId: string) {
    return sendPathIds(token, `/drive/${ownerId}/${mountId}/path/move`, 'PUT', { ids, targetParentId });
}

export function driveCopy(
    token: string,
    ownerId: string,
    mountId: string,
    ids: string[],
    target: { targetOwnerId: string; targetMountId: string; targetParentId: string },
) {
    return sendPathIds(token, `/drive/${ownerId}/${mountId}/path/copy`, 'POST', { ids, ...target });
}

export function driveTrash(token: string, ownerId: string, mountId: string, ids: string[]) {
    return sendPathIds(token, `/drive/${ownerId}/${mountId}/path/delete`, 'POST', { ids });
}

export function driveRestore(token: string, ownerId: string, mountId: string, ids: string[]) {
    return sendPathIds(token, `/drive/${ownerId}/${mountId}/trash/restore`, 'POST', { ids });
}

export function driveDeleteForever(token: string, ownerId: string, mountId: string, ids: string[]) {
    return sendPathIds(token, `/drive/${ownerId}/${mountId}/trash/delete`, 'POST', { ids });
}

// The messages of the ids a bulk route refused, once it answered 200.
export async function bulkFailures(res: Response): Promise<string[]> {
    return (await assertJson<BulkResult>(res)).failed.map((failure) => failure.message);
}

export async function driveUpload<T = DrivePath>(
    token: string,
    ownerId: string,
    mountId: string,
    parentId: string,
    file: File,
): Promise<T> {
    const formData = new FormData();
    formData.append('file', file);
    const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${parentId}`, {
        method: 'POST',
        body: formData,
    });
    const data = await res.json();
    return (Array.isArray(data) ? data[0] : data) as T;
}

export async function driveUploadMultiple<T = DrivePath>(
    token: string,
    ownerId: string,
    mountId: string,
    parentId: string,
    files: File[],
): Promise<T[]> {
    const formData = new FormData();
    for (const file of files) formData.append('file', file);
    const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${parentId}`, {
        method: 'POST',
        body: formData,
    });
    return res.json() as Promise<T[]>;
}

// Team admin actions run as alice.

export async function createTeam(ctx: TestContext, orgId: string, name: string): Promise<string> {
    const res = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/create-team', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, organizationId: orgId }),
    });
    return (await assertJson<OrgTeam>(res)).id;
}

export async function addMember(ctx: TestContext, teamId: string, userId: string): Promise<void> {
    await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/add-team-member', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teamId, userId }),
    });
}

export async function addTeamMount(ctx: TestContext, teamId: string, name: string): Promise<void> {
    await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(teamId)}/mount`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, storageType: 'local', maxSizeMB: 500 }),
    });
}

// A user's drive meets the larger of its own cap and the server default, so a test that fills a drive lowers both.
// Returns the restore for the test's `finally` or `afterAll`.
export async function capUserDrive(userId: string, mountId: string, maxSizeMB: number): Promise<() => Promise<void>> {
    const home = await getHome(userId);
    const snapshot = { ...home.drive.getMountConfig(mountId) };
    const defaultMB = getServerSettings().quotas.defaultMountMaxSizeMB;
    await updateServerSettings({ quotas: { defaultMountMaxSizeMB: maxSizeMB } });
    home.drive.updateMount({ ...snapshot, maxSizeMB });
    return async () => {
        home.drive.updateMount(snapshot);
        await updateServerSettings({ quotas: { defaultMountMaxSizeMB: defaultMB } });
    };
}

export async function firstMountId(token: string, ownerId: string): Promise<string> {
    const res = await authedRequest(token, `/drive/${ownerId}/mounts`);
    const mounts = await assertJson<MountInfo[]>(res);
    return mounts[0].id;
}

export function chatPost<T = unknown>(
    token: string,
    ownerId: string,
    mountId: string,
    path: string,
    body: Record<string, unknown>,
): Promise<T> {
    return authedRequest(token, `/chat/${ownerId}/${mountId}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    }).then((r) => r.json() as Promise<T>);
}

export function chatGet<T = unknown>(token: string, ownerId: string, mountId: string, path: string): Promise<T> {
    return authedRequest(token, `/chat/${ownerId}/${mountId}/${path}`).then((r) => r.json() as Promise<T>);
}

// Read-write although tests only read: a read-only open of a WAL database with no -shm beside it, as a closed home
// leaves it, fails with SQLITE_CANTOPEN.
export function openMountMetadata(metadataPath: string): Database {
    return new Database(metadataPath, { readwrite: true, create: false });
}

// The smallest valid 4x4 PNG.
export const TEST_PNG_BYTES = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 4, 8, 2, 0, 0, 0, 38, 147, 9, 41,
    0, 0, 0, 9, 112, 72, 89, 115, 0, 0, 3, 232, 0, 0, 3, 232, 1, 181, 123, 82, 107, 0, 0, 0, 17, 73, 68, 65, 84, 120,
    156, 99, 248, 207, 192, 0, 71, 8, 22, 94, 14, 0, 174, 147, 15, 241, 166, 148, 72, 35, 0, 0, 0, 0, 73, 69, 78, 68,
    174, 66, 96, 130,
]);

// Nothing to resolve: a document with no media, a workbook with no floating images.
export const NO_MEDIA = new Map<string, string>();

export { app, TEST_DATA_DIR };

// The draft attachment round-trip the mail tests share: upload a temp part, then put a draft that keeps it.
export async function uploadDraftAttachment(
    sessionToken: string,
    ownerId: string,
    file: File,
): Promise<{ tempId: string; filename: string; size: number; contentType: string }> {
    const form = new FormData();
    form.append('file', file);
    const res = await authedRequest(sessionToken, `/mail/${ownerId}/message/draft/attachment`, {
        method: 'POST',
        body: form,
    });
    return assertJson(res);
}

export async function putDraft(
    sessionToken: string,
    ownerId: string,
    mail: Partial<EmailDraft>,
    options: DraftUpdateOptions = {},
): Promise<EmailDraft> {
    const res = await authedRequest(sessionToken, `/mail/${ownerId}/message/draft`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            mail,
            tempAttachmentIds: options.tempAttachmentIds,
            keepAttachments: options.keepAttachments,
        }),
    });
    return assertJson(res);
}
