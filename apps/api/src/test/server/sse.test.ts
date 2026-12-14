import { afterEach, beforeAll, describe, expect, jest, spyOn, test } from 'bun:test';
import { MAX_BULK_IDS } from '@workspace/lib/constants/bulk';
import type { SSEvent, SSEventDrive } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { announceRestart, clearRestartNotice } from '../../lib/config/restart-notice';
import { createSSEStream, getHome } from '../../lib/home';
import { evictHome } from '../../lib/home/get-home';
import { drainHomeDeliveries } from '../../lib/home/home-relay';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    collectSSE,
    createTestUser,
    findOrFail,
    getTestContext,
    sessionIdOf,
} from '../setup';

describe('SSE', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    describe('SSE Endpoint', () => {
        test('requires authentication', async () => {
            const res = await ctx.app.handle(new Request(`http://localhost/sse/${ctx.alice.user.id}/events`));
            expect([401, 500]).toContain(res.status);
        });

        test('invalid session token returns error', async () => {
            const res = await authedRequest('invalid-token', `/sse/${ctx.alice.user.id}/events`);
            expect([401, 500]).toContain(res.status);
        });

        test('returns event-stream with correct headers', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/sse/${ctx.alice.user.id}/events`);
            // SSE streams use 200 but we manually check because assertJson would parse the body
            expect(res.status).toBe(200);
            expect(res.headers.get('content-type')).toContain('text/event-stream');
            expect(res.headers.get('cache-control')).toContain('no-cache');
            expect(res.body).toBeDefined();

            if (res.body) {
                const reader = res.body.getReader?.();
                if (reader) await reader.cancel();
            }
        });

        // A named event with no data never reaches EventSource.onmessage, so useSSE only ever sees an SSEvent.
        test('opens with the keepalive as a named event', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/sse/${ctx.alice.user.id}/events`);
            const reader = res.body?.getReader();
            // Bun hands the chunk over as the string Elysia wrote, though the body's type says bytes.
            const first: unknown = (await reader?.read())?.value;
            await reader?.cancel();
            expect(first).toBe('event: keepalive\n\n');
        });

        test('ownerId spoofing is rejected with 403', async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/sse/${ctx.alice.user.id}/events`);
            expect(res.status).toBe(403);
        });
    });

    describe('SSE Connection Management', () => {
        test('multiple clients can subscribe to same user', async () => {
            const res1 = await authedRequest(ctx.alice.user.sessionToken, `/sse/${ctx.alice.user.id}/events`);
            const res2 = await authedRequest(ctx.alice.user.sessionToken, `/sse/${ctx.alice.user.id}/events`);

            expect(res1.status).toBe(200);
            expect(res2.status).toBe(200);

            const reader1 = res1.body?.getReader();
            const reader2 = res2.body?.getReader();

            if (reader1) await reader1.cancel();
            if (reader2) await reader2.cancel();
        });

        test('stream can be cancelled', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/sse/${ctx.alice.user.id}/events`);

            expect(res.status).toBe(200);

            const reader = res.body?.getReader();
            if (!reader) return;

            await reader.cancel();

            expect(res.bodyUsed).toBe(true);
        });

        test('different users have separate event streams', async () => {
            const aliceRes = await authedRequest(ctx.alice.user.sessionToken, `/sse/${ctx.alice.user.id}/events`);
            const bobRes = await authedRequest(ctx.bob.user.sessionToken, `/sse/${ctx.bob.user.id}/events`);

            expect(aliceRes.status).toBe(200);
            expect(bobRes.status).toBe(200);

            const aliceReader = aliceRes.body?.getReader();
            const bobReader = bobRes.body?.getReader();

            if (aliceReader) await aliceReader.cancel();
            if (bobReader) await bobReader.cancel();
        });
    });

    describe('SSE ACL Events', () => {
        test('owner receives DRIVE_ACL_UPDATED when ACL is changed', async () => {
            // Create a folder to share
            const { data: root } = await ctx.alice.api
                .drive({ ownerId: ctx.alice.user.id })({ mountId: 'default' })
                .root.get();
            const { data: folder } = await ctx.alice.api
                .drive({ ownerId: ctx.alice.user.id })({ mountId: 'default' })
                .folder({ pathId: root!.id })
                .post({ folderName: 'sse-test-folder' });

            // Subscribe to Alice's SSE events
            const aliceSSE = await collectSSE(ctx.alice.user.id);

            // Set ACL - share with Bob
            await ctx.alice.api
                .drive({ ownerId: ctx.alice.user.id })({ mountId: 'default' })
                .path({ pathId: folder!.id })
                .acl.put({
                    add: [{ id: ctx.bob.user.email, read: true, write: false }],
                });

            await new Promise((r) => setTimeout(r, 50));
            aliceSSE.stop();

            const aclUpdated = aliceSSE.events.filter((e) => e.type === 'drive:acl-updated');
            expect(aclUpdated.length).toBeGreaterThanOrEqual(1);
            expect((aclUpdated[0] as SSEventDrive).path.id).toBe(folder!.id);
        });

        test('shared user receives DRIVE_ACL_UPDATED when ACL is modified on existing share', async () => {
            // Create a folder and share with Bob
            const { data: root } = await ctx.alice.api
                .drive({ ownerId: ctx.alice.user.id })({ mountId: 'default' })
                .root.get();
            const { data: folder } = await ctx.alice.api
                .drive({ ownerId: ctx.alice.user.id })({ mountId: 'default' })
                .folder({ pathId: root!.id })
                .post({ folderName: 'sse-shared-test' });

            await ctx.alice.api
                .drive({ ownerId: ctx.alice.user.id })({ mountId: 'default' })
                .path({ pathId: folder!.id })
                .acl.put({
                    add: [{ id: ctx.bob.user.email, read: true, write: false }],
                });

            // Now subscribe to Bob's SSE events
            const bobSSE = await collectSSE(ctx.bob.user.id);

            // Modify ACL — add Charlie (Bob already has share, so receiveSharedPathChange updates existing)
            await ctx.alice.api
                .drive({ ownerId: ctx.alice.user.id })({ mountId: 'default' })
                .path({ pathId: folder!.id })
                .acl.put({
                    add: [
                        { id: ctx.bob.user.id, read: true, write: true },
                        { id: ctx.charlie.user.email, read: true, write: false },
                    ],
                });

            // Bob's copy arrives through the async ACL fan-out, not inside the PUT.
            await drainHomeDeliveries();
            bobSSE.stop();

            // Bob should receive DRIVE_ACL_UPDATED (not just SHARED/UNSHARED) since the path was already shared
            const aclUpdated = bobSSE.events.filter((e) => e.type === 'drive:acl-updated');
            expect(aclUpdated.length).toBeGreaterThanOrEqual(1);
        });
    });

    describe('SSE Drive Events', () => {
        // An event names the path for invalidation and nothing more: the ACL lists every sharee's email, and the
        // relayed copy reaches every member's tab.
        test('a drive event carries the path ids, not the path row', async () => {
            const drive = ctx.alice.api.drive({ ownerId: ctx.alice.user.id })({ mountId: 'default' });
            const { data: root } = await drive.root.get();
            if (!root) throw new Error('no root');
            const { data: folder } = await drive.folder({ pathId: root.id }).post({ folderName: 'sse-payload' });
            if (!folder) throw new Error('no folder');
            const isShared = (e: SSEvent): e is SSEventDrive => e.type === SSEventType.DRIVE_ACL_SHARED;
            const bobSSE = await collectSSE(ctx.bob.user.id);
            await drive.path({ pathId: folder.id }).acl.put({
                add: [{ id: ctx.bob.user.email, read: true, write: false }],
            });
            await bobSSE.next(isShared);
            bobSSE.stop();

            const isRename = (e: SSEvent): e is SSEventDrive => e.type === SSEventType.DRIVE_PATH_RENAMED;
            const aliceSSE = await collectSSE(ctx.alice.user.id);
            await drive.path({ pathId: folder.id }).rename.put({ newName: 'sse-payload-renamed' });
            await aliceSSE.next(isRename);
            aliceSSE.stop();

            const renamed = aliceSSE.events.find(isRename);
            expect(renamed?.path).toEqual({
                ownerId: ctx.alice.user.id,
                mountId: 'default',
                id: folder.id,
                parentId: root.id,
                mimeType: folder.mimeType,
            });
            // The share mirror delivers the same event to the sharee's tabs, which must not see the ACL either.
            expect(Object.keys(bobSSE.events.find(isShared)?.path ?? {}).sort()).toEqual(
                ['id', 'mimeType', 'mountId', 'ownerId', 'parentId'].sort(),
            );
        });
    });

    describe('The restart notice', () => {
        afterEach(() => clearRestartNotice());

        // One open tab's stream, read on to the next restart notice it sends.
        async function openStream(userId: string) {
            const reader = createSSEStream(await getHome(userId), 'a session no keepalive reads').getReader();
            return {
                notice: async () => {
                    for (;;) {
                        const { value } = await reader.read();
                        if (value && 'type' in value && value.type === SSEventType.SERVER_RESTART_NOTICE)
                            return value.notice;
                    }
                },
                close: () => reader.cancel(),
            };
        }

        // Sent with null too, so a tab that reconnects to the restarted server drops the banner it held.
        test('a stream opens with the keepalive, then the notice, null when there is none', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/sse/${ctx.alice.user.id}/events`);
            const reader = res.body?.getReader();
            const chunks: unknown[] = [];
            for (let i = 0; i < 2; i++) chunks.push((await reader?.read())?.value);
            await reader?.cancel();
            expect(chunks).toEqual([
                'event: keepalive\n\n',
                `data: ${JSON.stringify({ type: SSEventType.SERVER_RESTART_NOTICE, notice: null })}\n\n`,
            ]);
        });

        test('a stream opened during a notice sends it with the time left', async () => {
            announceRestart(600, 'update', 'Back in five');
            const stream = await openStream(ctx.alice.user.id);
            const notice = await stream.notice();
            await stream.close();
            expect(notice).toEqual({
                reason: 'update',
                message: 'Back in five',
                msLeft: expect.any(Number),
                msSinceAnnounced: expect.any(Number),
            });
            expect(notice?.msLeft).toBeGreaterThan(590_000);
        });

        test("every user's open stream hears a notice and its clear", async () => {
            const alice = await openStream(ctx.alice.user.id);
            const bob = await openStream(ctx.bob.user.id);
            expect([await alice.notice(), await bob.notice()]).toEqual([null, null]);
            announceRestart(0, 'rollback', null);
            const told = {
                reason: 'rollback' as const,
                message: null,
                msLeft: 0,
                msSinceAnnounced: expect.any(Number),
            };
            expect([await alice.notice(), await bob.notice()]).toEqual([told, told]);
            clearRestartNotice();
            expect([await alice.notice(), await bob.notice()]).toEqual([null, null]);
            await alice.close();
            await bob.close();
        });
    });

    // The stream holds its Home, so an open tab keeps it loaded however long nobody sends a request. When the Home
    // closes anyway, such as for a restore or the shutdown, the stream ends and the browser reconnects to the next one.
    describe('A stream holds its Home', () => {
        const USER_IDLE_MS = 5 * 60_000;

        afterEach(() => jest.useRealTimers());

        async function newUser(name: string) {
            return createTestUser(`sse-${name}-${crypto.randomUUID()}@test.eigen.is`, 'pw-12345678', 'S');
        }

        async function newHome(name: string) {
            return getHome((await newUser(name)).id);
        }

        test('an open stream keeps its Home past the idle, and a cancelled one closes it at once', async () => {
            const user = await newUser('held');
            const home = await getHome(user.id);
            const reader = createSSEStream(home, await sessionIdOf(user.sessionToken)).getReader();
            jest.useFakeTimers();
            // A request re-arms the idle on the fake clock, so only the stream can keep the Home past it.
            home.touch();
            jest.advanceTimersByTime(USER_IDLE_MS + 60_000);
            expect(home.closing).toBe(false);

            // The last request is longer ago than the idle time, so the stream's release gives no fresh idle.
            await reader.cancel();
            jest.advanceTimersByTime(1);
            expect(home.closing).toBe(true);
            jest.useRealTimers();
            await home.close();
        });

        test('a stream ends when its Home closes, with its keepalive stopped and its hold released', async () => {
            const home = await newHome('ends');
            const hold = home.hold.bind(home);
            let released = false;
            spyOn(home, 'hold').mockImplementation((onClosing) => {
                const release = hold(onClosing);
                return () => {
                    released = true;
                    release();
                };
            });
            const intervals = spyOn(globalThis, 'setInterval');
            const reader = createSSEStream(home, 'a session no keepalive reads').getReader();
            const keepalive = intervals.mock.results[intervals.mock.calls.findIndex(([, ms]) => ms === 15_000)]?.value;
            intervals.mockRestore();
            const cleared = spyOn(globalThis, 'clearInterval');
            try {
                await evictHome(home.user.id);
                // Bounded, so a stream that never ends fails the test instead of hanging it.
                const ended = Promise.race([
                    (async () => {
                        while (!(await reader.read()).done) {}
                        return true;
                    })(),
                    Bun.sleep(2000).then(() => false),
                ]);
                expect(await ended).toBe(true);
                expect(cleared).toHaveBeenCalledWith(keepalive);
            } finally {
                cleared.mockRestore();
            }
            expect(released).toBe(true);
        });

        // Bun stops pulling once a stalled socket's buffer is full, so a tab that stops reading, such as a sleeping
        // laptop's, would have the stream queue every event until the socket times out.
        test('a stream nobody reads drops its backlog and lets go of its Home', async () => {
            const home = await newHome('stalled');
            const hold = home.hold.bind(home);
            let released = false;
            spyOn(home, 'hold').mockImplementation((onClosing) => {
                const release = hold(onClosing);
                return () => {
                    released = true;
                    release();
                };
            });
            const reader = createSSEStream(home, 'a session no keepalive reads').getReader();
            for (let i = 0; i < 100_000; i++) home.broadcast({ type: SSEventType.NOTIFICATION_CHANGED });

            expect(released).toBe(true);
            expect(await rejectionOf(reader.read())).toBeInstanceOf(Error);
            await home.close();
        });

        // A bulk change of a full selection, such as a move of that many mails, broadcasts one event per item in one turn.
        test('a stream that reads keeps a full bulk change queued in one turn', async () => {
            const home = await newHome('bulk');
            const reader = createSSEStream(home, 'a session no keepalive reads').getReader();
            for (let i = 0; i < MAX_BULK_IDS; i++) home.broadcast({ type: SSEventType.NOTIFICATION_CHANGED });
            // The Home's close ends the stream and keeps its queue, so the read below ends even if an event was lost.
            await home.close();

            let changed = 0;
            for (let read = await reader.read(); !read.done; read = await reader.read()) {
                if ('type' in read.value && read.value.type === SSEventType.NOTIFICATION_CHANGED) changed++;
            }
            expect(changed).toBe(MAX_BULK_IDS);
        });

        test('a stream opened on a closing Home fails with a 503 and leaves nothing running', async () => {
            const home = await newHome('closing');
            const closing = home.close();
            const intervals = spyOn(globalThis, 'setInterval');
            const subscribe = spyOn(home, 'subscribeSSE');
            let refusal: unknown;
            try {
                createSSEStream(home, 'a session no keepalive reads');
            } catch (err) {
                refusal = err;
            }
            const keepalives = intervals.mock.calls.filter(([, ms]) => ms === 15_000);
            intervals.mockRestore();
            expect(refusal).toMatchObject({ status: 503 });
            expect(keepalives).toEqual([]);
            expect(subscribe).not.toHaveBeenCalled();
            await closing;
        });
    });

    // The keepalive reads the session, the same read a collab socket's tick makes. The tests run it by hand: the callback
    // the stream gave setInterval, the real one, with no wait.
    describe('A stream ends with its session', () => {
        // Two sessions of one user, each with an open stream through the route.
        async function twoStreams() {
            const email = `sse-sessions-${crypto.randomUUID()}@test.eigen.is`;
            const first = await createTestUser(email, 'pw-12345678', 'S');
            const second = await createTestUser(email, 'pw-12345678', 'S');
            const intervals = spyOn(globalThis, 'setInterval');
            const open = async (token: string) => {
                const body = (await authedRequest(token, `/sse/${first.id}/events`)).body;
                if (!body) throw new Error('the stream has no body');
                return body.getReader();
            };
            const firstStream = await open(first.sessionToken);
            const secondStream = await open(second.sessionToken);
            const keepalives = intervals.mock.calls.filter(([, ms]) => ms === 15_000).map(([keepalive]) => keepalive);
            intervals.mockRestore();
            return {
                first,
                firstStream,
                secondStream,
                tick: async () => {
                    for (const keepalive of keepalives) keepalive();
                    await Bun.sleep(50);
                },
            };
        }

        // Bounded, so a stream that never ends fails the test instead of hanging it.
        async function ends(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<boolean> {
            const read = (async () => {
                while (!(await reader.read()).done) {}
                return true;
            })();
            return Promise.race([read, Bun.sleep(2000).then(() => false)]);
        }

        // Reads on to the next keepalive, which only a stream that still runs sends. The frames arrive as strings.
        async function keepsRunning(reader: ReadableStreamDefaultReader<Uint8Array>, tick: () => Promise<void>) {
            const keepalive = (async () => {
                for (;;) {
                    const { value, done } = await reader.read();
                    if (done) return false;
                    if (String(value).includes('event: keepalive')) return true;
                }
            })();
            await tick();
            expect(await keepalive).toBe(true);
            await reader.cancel();
        }

        test('a sign-out ends that stream at its next keepalive and keeps the other session', async () => {
            const { first, firstStream, secondStream, tick } = await twoStreams();
            await readOpeningFrames(firstStream);
            await readOpeningFrames(secondStream);

            expect((await authedRequest(first.sessionToken, '/auth/sign-out', authPost())).status).toBe(200);
            await tick();

            expect(await ends(firstStream)).toBe(true);
            await keepsRunning(secondStream, tick);
        });

        test('/auth/revoke-sessions ends the streams of every session', async () => {
            const { first, firstStream, secondStream, tick } = await twoStreams();

            expect((await authedRequest(first.sessionToken, '/auth/revoke-sessions', authPost())).status).toBe(200);
            await tick();

            expect(await ends(firstStream)).toBe(true);
            expect(await ends(secondStream)).toBe(true);
        });

        test("an admin's password reset ends the streams of every session", async () => {
            const { first, firstStream, secondStream, tick } = await twoStreams();

            const res = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${first.id}/password`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: 'a-new-password-1' }),
            });
            expect(res.status).toBe(200);
            await tick();

            expect(await ends(firstStream)).toBe(true);
            expect(await ends(secondStream)).toBe(true);
        });

        // Pins existing behaviour, on the clock: Space's Signed-in browsers signs a browser out from another one.
        test("signing a browser out from another ends that browser's stream within the 15-second keepalive", async () => {
            const email = `sse-revoke-${crypto.randomUUID()}@test.eigen.is`;
            const phone = await createTestUser(email, 'pw-12345678', 'S');
            const desk = await createTestUser(email, 'pw-12345678', 'S');
            const phoneId = await sessionIdOf(phone.sessionToken);
            const listed = await authedRequest(desk.sessionToken, '/auth/list-sessions');
            const { token } = findOrFail(
                await assertJson<{ id: string; token: string }[]>(listed),
                (row) => row.id === phoneId,
            );
            jest.useFakeTimers();
            try {
                const body = (await authedRequest(phone.sessionToken, `/sse/${phone.id}/events`)).body;
                if (!body) throw new Error('the stream has no body');
                const stream = body.getReader();
                await readOpeningFrames(stream);
                const revoked = await authedRequest(desk.sessionToken, '/auth/revoke-session', {
                    ...authPost(),
                    body: JSON.stringify({ token }),
                });
                expect(revoked.status).toBe(200);
                jest.advanceTimersByTime(15_000);
                jest.useRealTimers();
                expect(await ends(stream)).toBe(true);
            } finally {
                jest.useRealTimers();
            }
        });

        test('a password change that keeps the sessions ends nothing', async () => {
            const { first, firstStream, secondStream, tick } = await twoStreams();
            await readOpeningFrames(firstStream);
            await readOpeningFrames(secondStream);

            const res = await authedRequest(first.sessionToken, '/auth/change-password', {
                ...authPost(),
                body: JSON.stringify({ currentPassword: 'pw-12345678', newPassword: 'a-new-password-1' }),
            });
            expect(res.status).toBe(200);

            await keepsRunning(firstStream, tick);
            await keepsRunning(secondStream, tick);
        });

        function authPost(): RequestInit {
            return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' };
        }

        // The keepalive the stream opens with would answer keepsRunning before any tick.
        async function readOpeningFrames(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
            while (!String((await reader.read()).value).includes('home:data-epochs')) {}
        }
    });
});
