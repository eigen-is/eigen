import { afterAll, afterEach, beforeAll, describe, expect, jest, mock, spyOn, test } from 'bun:test';
import { MAX_BULK_IDS } from '@workspace/lib/constants/bulk';
import type { SSEvent, SSEventDrive } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { announceRestart, clearRestartNotice } from '../../lib/config/restart-notice';
import { eventLoopTurn } from '../../lib/core';
import { createSSEStream, getHome } from '../../lib/home';
import { evictHome } from '../../lib/home/get-home';
import { drainHomeDeliveries } from '../../lib/home/home-relay';
import * as userModule from '../../lib/user/user';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, collectSSE, createTestUser, getTestContext, sessionIdOf } from '../setup';
import { eventually, findOrFail, present } from '../wait-test-helpers';

describe('SSE', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    describe('SSE Endpoint', () => {
        test('requires authentication', async () => {
            const res = await ctx.app.handle(new Request(`http://localhost/sse/${ctx.alice.user.id}/events`));
            expect(res.status).toBe(401);
        });

        test('invalid session token returns error', async () => {
            const res = await authedRequest('invalid-token', `/sse/${ctx.alice.user.id}/events`);
            expect(res.status).toBe(401);
        });

        test('returns event-stream with correct headers', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/sse/${ctx.alice.user.id}/events`);
            expect(res.status).toBe(200);
            expect(res.headers.get('content-type')).toContain('text/event-stream');
            expect(res.headers.get('cache-control')).toContain('no-cache');
            await res.body?.cancel();
        });

        test('ownerId spoofing is rejected with 403', async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/sse/${ctx.alice.user.id}/events`);
            expect(res.status).toBe(403);
        });
    });

    describe('SSE Connection Management', () => {
        test('multiple clients can subscribe to same user', async () => {
            const open = async () => {
                const res = await authedRequest(ctx.alice.user.sessionToken, `/sse/${ctx.alice.user.id}/events`);
                expect(res.status).toBe(200);
                return present(res.body, 'the stream body').getReader();
            };
            const [first, second] = [await open(), await open()];
            // Bun hands the chunk over as the string Elysia wrote, though the body's type says bytes.
            const opening: unknown[] = [(await first.read()).value, (await second.read()).value];
            await first.cancel();
            await second.cancel();
            expect(opening).toEqual(['event: keepalive\n\n', 'event: keepalive\n\n']);
        });
    });

    describe('SSE ACL Events', () => {
        // A folder of Alice's, named for this run.
        async function aliceFolder() {
            const drive = ctx.alice.api.drive({ ownerId: ctx.alice.user.id })({ mountId: 'default' });
            const { data: root } = await drive.root.get();
            const { data: folder } = await drive
                .folder({ pathId: present(root, "Alice's root").id })
                .post({ folderName: `sse-${crypto.randomUUID()}` });
            return { drive, folder: present(folder, 'the new folder') };
        }

        test('owner receives DRIVE_ACL_UPDATED when ACL is changed', async () => {
            const { drive, folder } = await aliceFolder();
            const aliceSSE = await collectSSE(ctx.alice.user.id);

            await drive.path({ pathId: folder.id }).acl.put({
                add: [{ id: ctx.bob.user.email, read: true, write: false }],
            });

            await aliceSSE.next(isAclUpdated);
            aliceSSE.stop();
            expect(aliceSSE.events.find(isAclUpdated)?.path.id).toBe(folder.id);
        });

        test('shared user receives DRIVE_ACL_UPDATED when ACL is modified on existing share', async () => {
            const { drive, folder } = await aliceFolder();
            await drive.path({ pathId: folder.id }).acl.put({
                add: [{ id: ctx.bob.user.email, read: true, write: false }],
            });
            const bobSSE = await collectSSE(ctx.bob.user.id);

            // Bob already holds the share, so his copy is an update, not a new share.
            await drive.path({ pathId: folder.id }).acl.put({
                add: [
                    { id: ctx.bob.user.id, read: true, write: true },
                    { id: ctx.charlie.user.email, read: true, write: false },
                ],
            });

            // Bob's copy arrives through the async ACL fan-out, not inside the PUT.
            await drainHomeDeliveries();
            bobSSE.stop();
            expect(bobSSE.events.find(isAclUpdated)?.path.id).toBe(folder.id);
        });
    });

    describe('SSE Drive Events', () => {
        // An event names the path for invalidation and nothing more: the ACL lists every sharee's email, and the
        // relayed copy reaches every member's tab.
        test('a drive event carries the path ids, not the path row', async () => {
            const drive = ctx.alice.api.drive({ ownerId: ctx.alice.user.id })({ mountId: 'default' });
            const { data: root } = await drive.root.get();
            if (!root) throw new Error('no root');
            const { data: folder } = await drive
                .folder({ pathId: root.id })
                .post({ folderName: `sse-payload-${crypto.randomUUID()}` });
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
            await drive.path({ pathId: folder.id }).rename.put({ newName: `sse-renamed-${crypto.randomUUID()}` });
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
                        const { value, done } = await reader.read();
                        if (done) throw new Error('The stream ended before the notice');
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
                expect(await ends(reader)).toBe(true);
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
    // the stream gave setInterval, the real one, with no wait. The session reads it starts are the fence: once they and
    // a turn are past, a stream whose session is gone has ended.
    describe('A stream ends with its session', () => {
        const sessionReads: Promise<unknown>[] = [];
        const readSession = userModule.getSessionUser;

        beforeAll(() => {
            spyOn(userModule, 'getSessionUser').mockImplementation((sessionId) => {
                const read = readSession(sessionId);
                sessionReads.push(read);
                return read;
            });
        });

        afterAll(() => mock.restore());

        async function sessionChecksDone(): Promise<void> {
            await Promise.all(sessionReads.splice(0));
            await eventLoopTurn();
        }

        // Two sessions of one user, each with an open stream through the route, and a count of the streams that let
        // go of the Home.
        async function twoStreams() {
            const email = `sse-sessions-${crypto.randomUUID()}@test.eigen.is`;
            const first = await createTestUser(email, 'pw-12345678', 'S');
            const second = await createTestUser(email, 'pw-12345678', 'S');
            const home = await getHome(first.id);
            const hold = home.hold.bind(home);
            let released = 0;
            spyOn(home, 'hold').mockImplementation((onClosing) => {
                const release = hold(onClosing);
                return () => {
                    released++;
                    release();
                };
            });
            const intervals = spyOn(globalThis, 'setInterval');
            const open = async (token: string) => {
                const res = await authedRequest(token, `/sse/${first.id}/events`);
                return present(res.body, 'the stream body').getReader();
            };
            const firstStream = await open(first.sessionToken);
            const secondStream = await open(second.sessionToken);
            const keepalives = intervals.mock.calls.filter(([, ms]) => ms === 15_000).map(([keepalive]) => keepalive);
            intervals.mockRestore();
            return {
                first,
                firstStream,
                secondStream,
                released: () => released,
                tick: async () => {
                    for (const keepalive of keepalives) keepalive();
                    await sessionChecksDone();
                },
            };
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
            const { first, firstStream, secondStream, released, tick } = await twoStreams();
            await readOpeningFrames(firstStream);
            await readOpeningFrames(secondStream);

            expect((await authedRequest(first.sessionToken, '/auth/sign-out', authPost())).status).toBe(200);
            await tick();

            expect(await ends(firstStream)).toBe(true);
            expect(released()).toBe(1);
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
                const stream = present(body, 'the stream body').getReader();
                await readOpeningFrames(stream);
                const revoked = await authedRequest(desk.sessionToken, '/auth/revoke-session', {
                    ...authPost(),
                    body: JSON.stringify({ token }),
                });
                expect(revoked.status).toBe(200);
                jest.advanceTimersByTime(15_000);
                jest.useRealTimers();
                await sessionChecksDone();
                expect(await ends(stream)).toBe(true);
            } finally {
                jest.useRealTimers();
            }
        });

        test('a password change that keeps the sessions ends nothing', async () => {
            const { first, firstStream, secondStream, released, tick } = await twoStreams();
            await readOpeningFrames(firstStream);
            await readOpeningFrames(secondStream);

            const res = await authedRequest(first.sessionToken, '/auth/change-password', {
                ...authPost(),
                body: JSON.stringify({ currentPassword: 'pw-12345678', newPassword: 'a-new-password-1' }),
            });
            expect(res.status).toBe(200);
            await tick();

            expect(released()).toBe(0);
            await keepsRunning(firstStream, tick);
            await keepsRunning(secondStream, tick);
        });

        // So a tab hears of a restore of another home it reads, such as a team's, without a reconnect.
        test('a keepalive sends the data epochs again', async () => {
            const { firstStream, secondStream, tick } = await twoStreams();
            await readOpeningFrames(firstStream);
            await tick();

            let resent = false;
            (async () => {
                for (let read = await firstStream.read(); !read.done; read = await firstStream.read())
                    if (String(read.value).includes('home:data-epochs')) resent = true;
            })();
            expect(await eventually(async () => resent || undefined, 'the data epochs of the keepalive')).toBe(true);
            await firstStream.cancel();
            await secondStream.cancel();
        });

        function authPost(): RequestInit {
            return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' };
        }

        // The keepalive the stream opens with would answer keepsRunning before any tick.
        async function readOpeningFrames(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) throw new Error('The stream ended before the data epochs');
                if (String(value).includes('home:data-epochs')) return;
            }
        }
    });
});

// A stream that ends hands its reader `done` once its queue is read. The deadline makes one that never ends fail the
// test with this message rather than hang it.
async function ends(reader: ReadableStreamDefaultReader<unknown>): Promise<boolean> {
    let ended = false;
    (async () => {
        while (!(await reader.read()).done) {}
        ended = true;
    })();
    return eventually(async () => ended || undefined, 'the stream to end');
}

function isAclUpdated(event: SSEvent): event is SSEventDrive {
    return event.type === SSEventType.DRIVE_ACL_UPDATED;
}
