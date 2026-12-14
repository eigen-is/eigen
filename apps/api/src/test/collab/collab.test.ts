import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { COLLAB_AWARENESS_MESSAGE, COLLAB_SYNC_MESSAGE } from '@workspace/lib/constants/collab';
import type { ServerWebSocket } from 'elysia/ws/bun';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';

import { COLLAB_DB_CONFIG } from '../../lib/collab/db-config';
import { docUpdates } from '../../lib/collab/schema';
import { getHome } from '../../lib/home/get-home';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    driveGet,
    drivePost,
    eventually,
    firstMountId,
    getTestContext,
    listenOnPort,
    stopListening,
} from '../setup';

// A socket stand-in a CollabDocument subscribes, broadcasts to and closes: it records every frame and the close.
class SpyConn {
    public readyState: number = WebSocket.OPEN;
    public closedWith: { code?: number; reason?: string } | null = null;
    public readonly sent: unknown[] = [];

    public constructor(private readonly onSend?: () => void) {}

    public send(data: unknown): void {
        this.onSend?.();
        this.sent.push(data);
    }

    public close(code?: number, reason?: string): void {
        this.closedWith = { code, reason };
        this.readyState = WebSocket.CLOSED;
    }
}

// The document calls only send, readyState and close, so the rest of ServerWebSocket is left out, which takes a cast.
function makeSpyConn(onSend?: () => void): SpyConn & ServerWebSocket<undefined> {
    return new SpyConn(onSend) as unknown as SpyConn & ServerWebSocket<undefined>;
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
    let aliceMountId: string;
    let docId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceMountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
        const doc = await drivePost(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            aliceMountId,
            `folder/${root.id}/create/doc`,
            { fileName: `Collab Test Doc ${crypto.randomUUID()}` },
        );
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
                        add: [{ id: ctx.bob.user.email, read: true, write: false }],
                    }),
                },
            );

            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}/info`,
            );
            const data = await assertJson<{ canRead: boolean; canWrite: boolean; path: { id: string } }>(res);
            expect(data.canRead).toBe(true);
            expect(data.canWrite).toBe(false);
            expect(data.path.id).toBe(docId);
        });
    });

    // CollabDocument.handleMessage asks for write only for a frame that writes, and drops it without.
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
            const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
            const created = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${root.id}/create/doc`,
                { fileName: `Late Write ${crypto.randomUUID()}` },
            );
            const collab = await home.drive.getCollabDocument(aliceMountId, created.id);
            const sender = makeSpyConn();
            const peer = makeSpyConn();
            collab.subscribe(home.user, sender);
            collab.subscribe(home.user, peer);
            const { promise: checked, resolve: allow } = Promise.withResolvers<boolean>();

            const edit = new Y.Doc();
            edit.getMap('late-write').set('k', 'v');
            const handled = collab.handleMessage(sender, syncUpdateMessage(edit), () => checked);
            await home.drive.closeCollabDocument(aliceMountId, created.id);
            const sentAtClose = peer.sent.length;
            allow(true);
            await handled;

            expect(collab.doc.getMap('late-write').get('k')).toBeUndefined();
            expect(peer.sent.length).toBe(sentAtClose);
            const reopened = await home.drive.getCollabDocument(aliceMountId, created.id);
            try {
                expect(reopened.doc.getMap('late-write').get('k')).toBeUndefined();
            } finally {
                await home.drive.closeCollabDocument(aliceMountId, created.id);
            }
        });
    });

    describe('a document that closes', () => {
        test('a reopen while it closes yields a fresh, usable instance, and the old one closes its sockets', async () => {
            const home = await getHome(ctx.alice.user.id);
            const collab1 = await home.drive.getCollabDocument(aliceMountId, docId);
            const oldConn = makeSpyConn();
            collab1.subscribe(home.user, oldConn);

            // closeCollabDocument synchronously deletes the map entry, then suspends at the async
            // destruct. Reopening in that window must build a fresh doc, not the one being closed.
            const closing = home.drive.closeCollabDocument(aliceMountId, docId);
            const collab2 = await home.drive.getCollabDocument(aliceMountId, docId);
            await closing;

            expect(collab2).not.toBe(collab1);
            expect(oldConn.closedWith).toEqual({ code: undefined, reason: undefined });

            // A closed doc's handleMessage no-ops, so a write applying proves collab2 is live.
            const conn = makeSpyConn();
            const edit = new Y.Doc();
            edit.getMap('reopen-test').set('k', 'v');
            await collab2.handleMessage(conn, syncUpdateMessage(edit), async () => true);
            expect(collab2.doc.getMap('reopen-test').get('k')).toBe('v');
        });

        test('a close that finds the document opened again leaves data.db to the new one, whose edits are saved', async () => {
            const home = await getHome(ctx.alice.user.id);
            const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
            const created = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${root.id}/create/doc`,
                { fileName: `Reopen While Loading ${crypto.randomUUID()}` },
            );
            // The first open waits on data.db, so the close waits on that open while a second open holds data.db.
            const firstHold = Promise.withResolvers<void>();
            const holdDatabase = home.drive.holdDatabase.bind(home.drive);
            let holds = 0;
            const spy = spyOn(home.drive, 'holdDatabase').mockImplementation(async (mountId, config, pathId) => {
                if (holds++ === 0) await firstHold.promise;
                return holdDatabase(mountId, config, pathId);
            });
            try {
                const opening = home.drive.getCollabDocument(aliceMountId, created.id);
                await eventually(async () => (holds === 1 ? true : undefined), 'the first open to wait on data.db');
                const closing = home.drive.closeCollabDocument(aliceMountId, created.id);
                const reopened = await home.drive.getCollabDocument(aliceMountId, created.id);
                firstHold.resolve();
                await opening;
                await closing;

                const edit = new Y.Doc();
                edit.getMap('reopen-save').set('k', 'v');
                await reopened.handleMessage(makeSpyConn(), syncUpdateMessage(edit), async () => true);
            } finally {
                spy.mockRestore();
            }
            await home.drive.closeCollabDocument(aliceMountId, created.id);

            const loaded = await home.drive.getCollabDocument(aliceMountId, created.id);
            try {
                expect(loaded.doc.getMap('reopen-save').toJSON()).toEqual({ k: 'v' });
            } finally {
                await home.drive.closeCollabDocument(aliceMountId, created.id);
            }
        });

        test('an unsubscribe drops the sockets already closing too, so they hold the document open no longer', async () => {
            const home = await getHome(ctx.alice.user.id);
            const collab = await home.drive.getCollabDocument(aliceMountId, docId);
            const leaving = makeSpyConn();
            const closing = makeSpyConn();
            collab.subscribe(home.user, leaving);
            collab.subscribe(home.user, closing);
            closing.readyState = WebSocket.CLOSING;

            collab.unsubscribe(leaving);
            expect(collab.connectionCount).toBe(0);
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

    describe('a connection that leaves', () => {
        test("takes its cursor off the other connections' screens", async () => {
            const home = await getHome(ctx.alice.user.id);
            const collab = await home.drive.getCollabDocument(aliceMountId, docId);
            const leaver = makeSpyConn();
            const peer = makeSpyConn();
            collab.subscribe(home.user, leaver);
            collab.subscribe(home.user, peer);
            const leaverDoc = new Y.Doc();
            const leaverAwareness = new awarenessProtocol.Awareness(leaverDoc);
            leaverAwareness.setLocalState({ user: { name: 'leaver', userId: home.user.id } });
            // The peer's screen: every awareness frame the server sends it, applied as its browser would.
            const peerAwareness = new awarenessProtocol.Awareness(new Y.Doc());
            const seen = () => {
                for (const frame of peer.sent.splice(0)) {
                    if (!(frame instanceof Uint8Array)) continue;
                    const decoder = decoding.createDecoder(frame);
                    if (decoding.readVarUint(decoder) !== COLLAB_AWARENESS_MESSAGE) continue;
                    awarenessProtocol.applyAwarenessUpdate(peerAwareness, decoding.readVarUint8Array(decoder), null);
                }
                return peerAwareness.getStates().has(leaverDoc.clientID);
            };
            try {
                await collab.handleMessage(
                    leaver,
                    awarenessMessage(leaverAwareness, leaverDoc.clientID),
                    async () => true,
                );
                expect(seen()).toBe(true);

                collab.unsubscribe(leaver);
                expect(seen()).toBe(false);
            } finally {
                collab.unsubscribe(peer);
                leaverAwareness.destroy();
                peerAwareness.destroy();
            }
        });
    });

    // A text frame is never an update: only 'ping' gets an answer. Needs a real listening server.
    describe('a text frame on the socket', () => {
        let port: number;

        beforeAll(() => {
            port = listenOnPort();
        });

        afterAll(async () => {
            await stopListening();
        });

        test("'ping' is answered 'pong', and any other text gets no answer and leaves the socket open", async () => {
            // Bun's WebSocket takes headers, which the DOM type the compiler sees does not know.
            const ws: WebSocket = Reflect.construct(WebSocket, [
                `ws://localhost:${port}/ws/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}`,
                { headers: { cookie: `better-auth.session_token=${ctx.alice.user.sessionToken}` } },
            ]);
            ws.binaryType = 'arraybuffer';
            const texts: string[] = [];
            const step2 = Promise.withResolvers<void>();
            ws.onmessage = ({ data }) => {
                if (typeof data === 'string') texts.push(data);
                else if (data instanceof ArrayBuffer) {
                    const decoder = decoding.createDecoder(new Uint8Array(data));
                    const isSync = decoding.readVarUint(decoder) === 0;
                    if (isSync && decoding.readVarUint(decoder) === syncProtocol.messageYjsSyncStep2) step2.resolve();
                }
            };
            await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
            try {
                // The server answers frames in order, so once the step 1 sent last is answered, every text before it is.
                const step1 = encoding.createEncoder();
                encoding.writeVarUint(step1, 0);
                syncProtocol.writeSyncStep1(step1, new Y.Doc());
                ws.send('invalid string data');
                ws.send('ping');
                ws.send(new Uint8Array(encoding.toUint8Array(step1)));
                await step2.promise;
                expect(texts).toEqual(['pong']);
                expect(ws.readyState).toBe(WebSocket.OPEN);
            } finally {
                ws.close();
            }
        });
    });
});
