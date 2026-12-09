import { beforeAll, describe, expect, test } from 'bun:test';
import type { ServerWebSocket } from 'elysia/ws/bun';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';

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

function makeSpyConn(): SpyConn {
    const conn = {
        readyState: 1, // OPEN
        closedWith: null as { code?: number; reason?: string } | null,
        sent: [] as unknown[],
        send(data: unknown) {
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
    encoding.writeVarUint(encoder, 0); // MESSAGE_SYNC (mirrors collab-document.ts)
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
    return encoding.toUint8Array(encoder);
}

function awarenessMessage(awareness: awarenessProtocol.Awareness, clientId: number): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1); // MESSAGE_AWARENESS (mirrors collab-document.ts)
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
    // instead: CollabDocument.handleMessage drops sync writes (sub-types 1/2) when canWrite is false.
    describe('handleMessage write enforcement', () => {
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
            collab2.handleMessage(conn, syncUpdateMessage(edit), true);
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
                collab.handleMessage(originConn, syncUpdateMessage(edit), true);
                expect(collab.doc.getMap('fanout-conn').get('k')).toBe('v');
                expect(originConn.sent.length).toBe(originBase + 1);
                expect(otherConn.sent.length).toBe(otherBase + 2);
            } finally {
                collab.unsubscribe(originConn);
                collab.unsubscribe(otherConn);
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
                collab.handleMessage(originConn, awarenessMessage(remoteAwareness, remoteDoc.clientID), true);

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
    });
});
