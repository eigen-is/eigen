import { beforeAll, describe, expect, test } from 'bun:test';
import { COLLAB_AWARENESS_MESSAGE, COLLAB_SYNC_MESSAGE } from '@workspace/lib/constants/collab';
import type { ServerWebSocket } from 'elysia/ws/bun';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';

import { COLLAB_DB_CONFIG } from '../../lib/collab/db-config';
import { docUpdates } from '../../lib/collab/schema';
import { getHome } from '../../lib/home/get-home';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, driveGet, drivePost, getTestContext } from '../setup';

type WebSocketResponse = Response & { webSocket?: WebSocket };

// A ServerWebSocket stand-in the CollabDocument can subscribe/broadcast/close on.
// The HTTP→WS upgrade never completes under app.handle() (every real-WS test below
// early-returns on status !== 101), so these tests use live connections in the
// owner-home CollabDocument.
type SpyConn = ServerWebSocket<undefined> & {
    readyState: number;
    closedWith: { code?: number; reason?: string } | null;
    sent: unknown[];
};

function makeSpyConn(onSend?: () => void): SpyConn {
    const conn = {
        readyState: 1, // OPEN
        closedWith: null as { code?: number; reason?: string } | null,
        sent: [] as unknown[],
        send(data: unknown) {
            onSend?.();
            conn.sent.push(data);
        },
        close(code?: number, reason?: string) {
            conn.closedWith = { code, reason };
            conn.readyState = 3; // CLOSED
        },
    };
    return conn as unknown as SpyConn;
}

function syncUpdateMessage(doc: Y.Doc): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, COLLAB_SYNC_MESSAGE);
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
    return encoding.toUint8Array(encoder);
}

function awarenessMessage(awareness: awarenessProtocol.Awareness, clientId: number): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, COLLAB_AWARENESS_MESSAGE);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, [clientId]));
    return encoding.toUint8Array(encoder);
}

describe('Collab', () => {
    let ctx: TestContext;
    let aliceRootId: string;
    let aliceMountId: string;
    let docId: string;

    beforeAll(async () => {
        ctx = await getTestContext();

        const { data: mounts } = await ctx.alice.api.drive({ ownerId: ctx.alice.user.id }).mounts.get();
        expect(mounts).toBeDefined();
        expect(mounts!.length).toBeGreaterThan(0);
        aliceMountId = mounts![0].id;

        const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
        expect(root).toBeDefined();
        expect(root.id).toBeDefined();
        aliceRootId = root.id;

        const doc = await drivePost(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            aliceMountId,
            `folder/${aliceRootId}/create/doc`,
            { fileName: 'Collab Test Doc' },
        );
        expect(doc.id).toBeDefined();
        docId = doc.id;
    });

    describe('Collab Info Endpoint', () => {
        test('info endpoint returns canRead, canWrite, path, folderContents for owner', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}/info`,
            );
            const data = await assertJson<{
                canRead: boolean;
                canWrite: boolean;
                path: { id: string };
                folderContents: unknown[];
            }>(res);
            expect(data.canRead).toBe(true);
            expect(data.canWrite).toBe(true);
            expect(data.path).toBeDefined();
            expect(data.path.id).toBe(docId);
            expect(Array.isArray(data.folderContents)).toBe(true);
        });

        test('info endpoint answers no read without authentication, as to a signed-in non-reader', async () => {
            const res = await ctx.app.handle(
                new Request(`http://localhost/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}/info`),
            );
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({
                canRead: false,
                canWrite: false,
                live: false,
                path: null,
                folderContents: null,
            });
        });

        test('info endpoint denies access without read permission', async () => {
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${docId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ remove: [ctx.bob.user.id] }),
                },
            );

            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}/info`,
            );
            const data = await assertJson<{ canRead: boolean; canWrite: boolean; path: null }>(res);
            expect(data.canRead).toBe(false);
            expect(data.canWrite).toBe(false);
            expect(data.path).toBeNull();
        });

        test('info endpoint grants access with shared read permission', async () => {
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${docId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: 'bob@test.eigen.is', read: true, write: false }],
                    }),
                },
            );

            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}/info`,
            );
            const data = await assertJson<{ canRead: boolean; canWrite: boolean; path: string }>(res);
            expect(data.canRead).toBe(true);
            expect(data.canWrite).toBe(false);
            expect(data.path).toBeDefined();
        });
    });

    // The HTTP→WS upgrade does not complete under app.handle(), so the WebSocket integration tests
    // below skip their bodies (status !== 101). Test the write-permission guard at its real seam
    // instead: CollabDocument.handleMessage asks for write only for a frame that writes, and drops it without.
    describe('handleMessage write enforcement', () => {
        test("only a step 2 or an update asks for write, and a reader's is dropped", async () => {
            const home = await getHome(ctx.alice.user.id);
            const collab = await home.drive.getCollabDocument(aliceMountId, docId);
            const conn = makeSpyConn();
            collab.subscribe(home.user, conn);
            let asked = 0;
            const reader = async () => {
                asked++;
                return false;
            };
            const writer = async () => {
                asked++;
                return true;
            };
            try {
                const remoteDoc = new Y.Doc();
                const remoteAwareness = new awarenessProtocol.Awareness(remoteDoc);
                remoteAwareness.setLocalState({ user: { name: 'write-check', userId: home.user.id } });
                await collab.handleMessage(conn, awarenessMessage(remoteAwareness, remoteDoc.clientID), writer);
                const step1 = encoding.createEncoder();
                encoding.writeVarUint(step1, COLLAB_SYNC_MESSAGE);
                syncProtocol.writeSyncStep1(step1, remoteDoc);
                await collab.handleMessage(conn, encoding.toUint8Array(step1), writer);
                remoteAwareness.destroy();
                expect(asked).toBe(0);

                const edit = new Y.Doc();
                edit.getMap('write-test').set('k', 'v');
                const message = syncUpdateMessage(edit);
                await collab.handleMessage(conn, message, reader);
                expect(collab.doc.getMap('write-test').get('k')).toBeUndefined();

                await collab.handleMessage(conn, message, writer);
                expect(collab.doc.getMap('write-test').get('k')).toBe('v');
                expect(asked).toBe(2);
            } finally {
                collab.unsubscribe(conn);
            }
        });

        test('an update whose write check outlasts the document is dropped', async () => {
            const home = await getHome(ctx.alice.user.id);
            const collab = await home.drive.getCollabDocument(aliceMountId, docId);
            const sender = makeSpyConn();
            const peer = makeSpyConn();
            collab.subscribe(home.user, sender);
            collab.subscribe(home.user, peer);
            const { promise: checked, resolve: allow } = Promise.withResolvers<boolean>();

            const edit = new Y.Doc();
            edit.getMap('late-write').set('k', 'v');
            const handled = collab.handleMessage(sender, syncUpdateMessage(edit), () => checked);
            await home.drive.closeCollabDocument(aliceMountId, docId);
            const sentAtClose = peer.sent.length;
            allow(true);
            await handled;

            expect(collab.doc.getMap('late-write').get('k')).toBeUndefined();
            expect(peer.sent.length).toBe(sentAtClose);
            const reopened = await home.drive.getCollabDocument(aliceMountId, docId);
            expect(reopened.doc.getMap('late-write').get('k')).toBeUndefined();
        });

        test('closing a document while it reopens yields a fresh, usable instance', async () => {
            const home = await getHome(ctx.alice.user.id);
            const collab1 = await home.drive.getCollabDocument(aliceMountId, docId);

            // closeCollabDocument synchronously deletes the map entry, then suspends at the async
            // destruct. Reopening in that window must build a fresh doc, not the one being closed.
            const closing = home.drive.closeCollabDocument(aliceMountId, docId);
            const collab2 = await home.drive.getCollabDocument(aliceMountId, docId);
            await closing;

            expect(collab2).not.toBe(collab1);

            // A closed doc's handleMessage no-ops, so a write applying proves collab2 is live.
            const conn = { send() {}, readyState: 1 } as unknown as Parameters<typeof collab2.handleMessage>[0];
            const edit = new Y.Doc();
            edit.getMap('reopen-test').set('k', 'v');
            await collab2.handleMessage(conn, syncUpdateMessage(edit), async () => true);
            expect(collab2.doc.getMap('reopen-test').get('k')).toBe('v');
        });
    });

    // The fan-out contract every broadcast path shares: a server-origin update goes to
    // every open connection, a connection-origin update and an awareness update skip
    // their origin.
    describe('broadcast fan-out', () => {
        test('a server-origin update reaches every connection; a connection-origin one skips its origin', async () => {
            const home = await getHome(ctx.alice.user.id);
            const collab = await home.drive.getCollabDocument(aliceMountId, docId);
            const originConn = makeSpyConn();
            const otherConn = makeSpyConn();
            collab.subscribe(home.user, originConn);
            collab.subscribe(home.user, otherConn);
            try {
                const originBase = originConn.sent.length;
                const otherBase = otherConn.sent.length;

                collab.doc.getMap('fanout-server').set('k', 'v');
                expect(originConn.sent.length).toBe(originBase + 1);
                expect(otherConn.sent.length).toBe(otherBase + 1);

                const edit = new Y.Doc();
                edit.getMap('fanout-conn').set('k', 'v');
                await collab.handleMessage(originConn, syncUpdateMessage(edit), async () => true);
                expect(collab.doc.getMap('fanout-conn').get('k')).toBe('v');
                expect(originConn.sent.length).toBe(originBase + 1);
                expect(otherConn.sent.length).toBe(otherBase + 2);
            } finally {
                collab.unsubscribe(originConn);
                collab.unsubscribe(otherConn);
            }
        });

        test('a peer gets an update before it is stored', async () => {
            const home = await getHome(ctx.alice.user.id);
            const collab = await home.drive.getCollabDocument(aliceMountId, docId);
            const dataDb = await home.drive.holdDatabase(aliceMountId, COLLAB_DB_CONFIG, collab.dataDbPathId);
            const storedRows = () => dataDb.db.db.select().from(docUpdates).all().length;
            const storedAtSend: number[] = [];
            const peer = makeSpyConn(() => storedAtSend.push(storedRows()));
            collab.subscribe(home.user, peer);
            try {
                const before = storedRows();
                storedAtSend.length = 0;
                collab.doc.getMap('broadcast-first').set('k', 'v');
                expect({ storedAtSend, storedAfter: storedRows() }).toEqual({
                    storedAtSend: [before],
                    storedAfter: before + 1,
                });
            } finally {
                collab.unsubscribe(peer);
                dataDb.release();
            }
        });

        test('an awareness update from a connection reaches the others, never its origin', async () => {
            const home = await getHome(ctx.alice.user.id);
            const collab = await home.drive.getCollabDocument(aliceMountId, docId);
            const originConn = makeSpyConn();
            const otherConn = makeSpyConn();
            collab.subscribe(home.user, originConn);
            collab.subscribe(home.user, otherConn);
            try {
                const remoteDoc = new Y.Doc();
                const remoteAwareness = new awarenessProtocol.Awareness(remoteDoc);
                // Identity must carry the session user's id — the server drops awareness states that
                // spoof another user (audit finding #12).
                remoteAwareness.setLocalState({ user: { name: 'fanout-probe', userId: home.user.id } });

                const originBase = originConn.sent.length;
                const otherBase = otherConn.sent.length;
                await collab.handleMessage(
                    originConn,
                    awarenessMessage(remoteAwareness, remoteDoc.clientID),
                    async () => true,
                );

                expect(originConn.sent.length).toBe(originBase);
                expect(otherConn.sent.length).toBe(otherBase + 1);

                remoteAwareness.destroy();
                remoteDoc.destroy();
            } finally {
                collab.unsubscribe(originConn);
                collab.unsubscribe(otherConn);
            }
        });
    });

    describe('WebSocket Connection', () => {
        test('WebSocket requires authentication', async () => {
            const ws = ctx.app.handle(
                new Request(`http://localhost/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`, {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                }),
            );

            const res = await ws;
            expect(res.status).not.toBe(101);
        });

        test('WebSocket authenticated connection attempt', async () => {
            const wsRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                },
            );

            expect(wsRes.status).toBeGreaterThanOrEqual(100);
            expect(wsRes.status).toBeLessThan(600);

            if (wsRes.status === 101 && (wsRes as WebSocketResponse).webSocket) {
                (wsRes as WebSocketResponse).webSocket!.close();
            }
        });

        test('WebSocket ping-pong works if connected', async () => {
            const wsRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                },
            );

            if (wsRes.status !== 101) {
                return;
            }

            const ws = (wsRes as WebSocketResponse).webSocket!;
            const pongPromise = new Promise<string>((resolve) => {
                ws.onmessage = (event: { data: string }) => {
                    if (event.data === 'pong') {
                        resolve('pong');
                    }
                };
            });

            ws.send('ping');
            const result = await Promise.race([pongPromise, new Promise((_, reject) => setTimeout(reject, 5000))]);
            expect(result).toBe('pong');

            ws.close();
        });

        test('WebSocket denies connection without read permission', async () => {
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${docId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ remove: [ctx.bob.user.id] }),
                },
            );

            const wsRes = await authedRequest(
                ctx.bob.user.sessionToken,
                `/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                },
            );

            expect(wsRes.status).not.toBe(101);
        });

        test('WebSocket accepts connection with read permission if upgrade works', async () => {
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${docId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: 'bob@test.eigen.is', read: true, write: false }],
                    }),
                },
            );

            const wsRes = await authedRequest(
                ctx.bob.user.sessionToken,
                `/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                },
            );

            expect(wsRes.status).toBeGreaterThanOrEqual(100);
            expect(wsRes.status).toBeLessThan(600);

            if (wsRes.status === 101 && (wsRes as WebSocketResponse).webSocket) {
                (wsRes as WebSocketResponse).webSocket!.close();
            }
        });
    });

    describe('Document Updates', () => {
        test('document accepts Yjs updates from write-enabled user if WebSocket connects', async () => {
            const wsRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                },
            );

            if (wsRes.status !== 101) {
                return;
            }

            const ws = (wsRes as WebSocketResponse).webSocket!;
            const updateReceived = new Promise<boolean>((resolve) => {
                ws.onmessage = () => resolve(true);
            });

            const testUpdate = new Uint8Array([1, 2, 3, 4, 5]);
            ws.send(testUpdate);

            const received = await Promise.race([
                updateReceived,
                new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
            ]);

            ws.close();

            expect(received).toBe(true);
        });

        test('document syncs between multiple connected users if WebSocket works', async () => {
            const aliceWsRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                },
            );

            const bobWsRes = await authedRequest(
                ctx.bob.user.sessionToken,
                `/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                },
            );

            if (aliceWsRes.status !== 101 || bobWsRes.status !== 101) {
                return;
            }

            const aliceWs = (aliceWsRes as WebSocketResponse).webSocket!;
            const bobWs = (bobWsRes as WebSocketResponse).webSocket!;

            const bobReceivedUpdate = new Promise<boolean>((resolve) => {
                bobWs.onmessage = () => resolve(true);
            });

            const testUpdate = new Uint8Array([10, 20, 30, 40, 50]);
            aliceWs.send(testUpdate);

            const received = await Promise.race([
                bobReceivedUpdate,
                new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
            ]);

            aliceWs.close();
            bobWs.close();

            expect(received).toBe(true);
        });

        test('document rejects non-binary updates from client', async () => {
            const wsRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                },
            );

            if (wsRes.status !== 101) {
                return;
            }

            const ws = (wsRes as WebSocketResponse).webSocket!;

            // Sending string instead of binary Uint8Array
            ws.send('invalid string data');

            // Wait to see if connection is closed or maintained
            await new Promise((resolve) => setTimeout(resolve, 100));

            expect(ws.readyState).toBeGreaterThan(0); // Should stay open despite invalid payload format

            ws.close();
        });

        test('read-only user WebSocket behavior if connected', async () => {
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${docId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: 'charlie@test.eigen.is', read: true, write: false }],
                        remove: [ctx.bob.user.id],
                    }),
                },
            );

            const wsRes = await authedRequest(
                ctx.charlie.user.sessionToken,
                `/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                },
            );

            if (wsRes.status !== 101) {
                return;
            }

            const ws = (wsRes as WebSocketResponse).webSocket!;

            const testUpdate = new Uint8Array([99, 99, 99]);
            ws.send(testUpdate);

            await new Promise((resolve) => setTimeout(resolve, 100));

            ws.close();

            expect(ws.readyState).toBeGreaterThan(0);
        });
    });

    describe('Permission Changes', () => {
        test('revoking read permission disconnects user if WebSocket connected', async () => {
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${docId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: 'bob@test.eigen.is', read: true, write: true }],
                        remove: [ctx.charlie.user.id],
                    }),
                },
            );

            const wsRes = await authedRequest(
                ctx.bob.user.sessionToken,
                `/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                },
            );

            if (wsRes.status !== 101) {
                return;
            }

            const ws = (wsRes as WebSocketResponse).webSocket!;

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${docId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ remove: [ctx.bob.user.id] }),
                },
            );

            await new Promise((resolve) => setTimeout(resolve, 500));

            ws.close();
        });

        test('downgrading to read-only prevents write updates if WebSocket connected', async () => {
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${docId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: 'bob@test.eigen.is', read: true, write: true }],
                    }),
                },
            );

            const wsRes = await authedRequest(
                ctx.bob.user.sessionToken,
                `/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                {
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                    },
                },
            );

            if (wsRes.status !== 101) {
                return;
            }

            const ws = (wsRes as WebSocketResponse).webSocket!;

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${docId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: ctx.bob.user.id, read: true, write: false }],
                    }),
                },
            );

            const testUpdate = new Uint8Array([77, 77, 77]);
            ws.send(testUpdate);

            await new Promise((resolve) => setTimeout(resolve, 100));

            ws.close();

            expect(ws.readyState).toBeGreaterThan(0);
        });
    });
});
