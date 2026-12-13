import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { FileEvent } from '@workspace/lib/types/file-history';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';

import type { CollabDocument } from '../../lib/collab/collab-document';
import { getHome } from '../../lib/home';
import { testRef } from '../reference-test-helpers';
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

// A genuine Yjs sync-update frame (MESSAGE_SYNC=0 + messageYjsUpdate), the exact
// shape the client sends and CollabDocument.handleMessage applies to the shared doc.
function syncUpdateMessage(value: string): Uint8Array<ArrayBuffer> {
    const edit = new Y.Doc();
    edit.getMap('edited-events-test').set(value, value);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0); // MESSAGE_SYNC (mirrors collab-document.ts)
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(edit));
    return new Uint8Array(encoding.toUint8Array(encoder));
}

async function editedRows(token: string, ownerId: string, mountId: string, pathId: string): Promise<FileEvent[]> {
    const events = await assertJson<FileEvent[]>(
        await authedRequest(token, `/drive/${ownerId}/${mountId}/path/${pathId}/history`),
    );
    return events.filter((e) => e.eventType === 'edited');
}

// A real Bun WebSocket client carrying Alice's session cookie in the upgrade request.
async function openCollabWs(
    port: number,
    ownerId: string,
    mountId: string,
    pathId: string,
    token: string,
): Promise<WebSocket> {
    // Bun's WebSocket takes headers, which the DOM type the compiler sees does not know.
    const ws: WebSocket = Reflect.construct(WebSocket, [
        `ws://localhost:${port}/ws/collab/${ownerId}/${mountId}/${pathId}`,
        { headers: { cookie: `better-auth.session_token=${token}` } },
    ]);
    await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = reject;
    });
    return ws;
}

// Sends one update and resolves once the document has handled it. The edit is recorded inside that call, so a
// record that would follow has been started by then.
async function sendHandled(ws: WebSocket, document: CollabDocument, value: string): Promise<void> {
    const handled = Promise.withResolvers<void>();
    const spy = spyOn(document, 'handleMessage').mockImplementation(async (conn, message, canWrite) => {
        spy.mockRestore();
        await document.handleMessage(conn, message, canWrite);
        handled.resolve();
    });
    ws.send(syncUpdateMessage(value));
    await handled.promise;
}

// Needs a real listening server: only a genuine WS upgrade through Elysia's Bun adapter
// allocates the per-event ElysiaWS wrappers whose identity mismatch this fix addresses;
// app.handle() never completes the upgrade.
describe('Collab edited file-events', () => {
    let ctx: TestContext;
    let ownerId: string;
    let mountId: string;
    let token: string;
    let rootId: string;
    let port: number;

    beforeAll(async () => {
        ctx = await getTestContext();
        ownerId = ctx.alice.user.id;
        token = ctx.alice.user.sessionToken;
        mountId = await firstMountId(token, ownerId);
        rootId = (await driveGet(token, ownerId, mountId, 'root')).id;
        port = listenOnPort();
    });

    afterAll(async () => {
        await stopListening();
    });

    async function openDocument(pathId: string): Promise<CollabDocument> {
        return (await getHome(ownerId)).drive.getCollabDocument(mountId, pathId);
    }

    // A file of its own, with a socket open on it, so no other test's edit has started its throttle.
    async function openEditedDoc(kind: 'doc' | 'stickies') {
        const file = await drivePost(token, ownerId, mountId, `folder/${rootId}/create/${kind}`, {
            fileName: `Edited Events ${kind} ${crypto.randomUUID()}`,
        });
        const ws = await openCollabWs(port, ownerId, mountId, file.id, token);
        return { pathId: file.id, ws, document: await openDocument(file.id) };
    }

    // The edited rows the handling of one update starts to record.
    async function recordsDuring(send: () => Promise<void>): Promise<number> {
        const record = spyOn((await getHome(ownerId)).drive, 'recordFileEvent');
        try {
            await send();
            return record.mock.calls.filter(([, , , event]) => event.eventType === 'edited').length;
        } finally {
            record.mockRestore();
        }
    }

    async function firstEditedRows(pathId: string): Promise<FileEvent[]> {
        return eventually(async () => {
            const found = await editedRows(token, ownerId, mountId, pathId);
            return found.length > 0 ? found : undefined;
        }, 'the edited row');
    }

    test('a real Yjs update over the WS records exactly one edited row attributed to alice', async () => {
        const { pathId, ws, document } = await openEditedDoc('doc');
        try {
            expect(await recordsDuring(() => sendHandled(ws, document, 'one'))).toBe(1);

            const rows = await firstEditedRows(pathId);
            expect(rows).toHaveLength(1);
            expect(rows[0].actor).toBe(testRef(ownerId));
        } finally {
            ws.close();
        }
    });

    test('a second update within the throttle window does NOT add a second edited row', async () => {
        const { pathId, ws, document } = await openEditedDoc('doc');
        try {
            expect(await recordsDuring(() => sendHandled(ws, document, 'one'))).toBe(1);
            await firstEditedRows(pathId);
            expect(await recordsDuring(() => sendHandled(ws, document, 'two'))).toBe(0);

            const rows = await editedRows(token, ownerId, mountId, pathId);
            expect(rows).toHaveLength(1);
        } finally {
            ws.close();
        }
    });

    test('a real Yjs update on a stickies board records NO edited row (its activity is fully specific)', async () => {
        const { pathId, ws, document } = await openEditedDoc('stickies');
        try {
            expect(await recordsDuring(() => sendHandled(ws, document, 'board-edit'))).toBe(0);
            expect(document.doc.getMap('edited-events-test').get('board-edit')).toBe('board-edit');

            const rows = await editedRows(token, ownerId, mountId, pathId);
            expect(rows).toHaveLength(0);
        } finally {
            ws.close();
        }
    });

    test('a clean disconnect drops the connection and leaves history intact', async () => {
        const { pathId, ws, document } = await openEditedDoc('doc');
        try {
            await sendHandled(ws, document, 'one');
            await firstEditedRows(pathId);
            expect(document.connectionCount).toBe(1);

            const closed = new Promise<void>((resolve) => {
                ws.onclose = () => resolve();
            });
            ws.close();
            await closed;
            // The server's close handler unsubscribes the raw socket after the client sees the close.
            await eventually(async () => (document.connectionCount === 0 ? true : undefined), 'the unsubscribe');
            expect(document.connectionCount).toBe(0);

            // A reconnect and an update after the disconnect reach the document, which lingers open with its edit
            // throttle, so the update records no second row.
            const again = await openCollabWs(port, ownerId, mountId, pathId, token);
            try {
                expect(await recordsDuring(async () => sendHandled(again, await openDocument(pathId), 'three'))).toBe(
                    0,
                );
                expect(again.readyState).toBe(WebSocket.OPEN);
                expect(document.doc.getMap('edited-events-test').get('three')).toBe('three');
            } finally {
                again.close();
            }

            const rows = await editedRows(token, ownerId, mountId, pathId);
            expect(rows).toHaveLength(1);
        } finally {
            ws.close();
        }
    });
});
