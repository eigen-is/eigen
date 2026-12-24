// What tests share to drive a CollabDocument: a stand-in for a browser tab's WebSocket that records every frame the
// document sends it and how it was closed, and the frames a tab sends, such as an edit or a cursor. Collab, backup and
// drive tests hand both to a document they opened through the Home, and send the same frames over a real socket.

import { COLLAB_AWARENESS_MESSAGE, COLLAB_SYNC_MESSAGE } from '@workspace/lib/constants/collab';
import type { ServerWebSocket } from 'elysia/ws/bun';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';

export type SpyConn = ServerWebSocket<undefined> & {
    // Writable, so a test can close the tab's side of the socket.
    readyState: ServerWebSocket<undefined>['readyState'];
    closedWith: { code?: number; reason?: string } | null;
    // Each frame sent, and beside it the compress flag it was sent with.
    readonly sent: Uint8Array[];
    readonly compressed: (boolean | undefined)[];
};

// `onSend` runs before each frame is recorded, so a test can act at the moment the document sends.
export function makeSpyConn(onSend?: () => void): SpyConn {
    const conn: SpyConn = {
        data: undefined,
        readyState: WebSocket.OPEN,
        closedWith: null,
        remoteAddress: '127.0.0.1',
        subscriptions: [],
        sent: [],
        compressed: [],
        send(data, compress) {
            if (!(data instanceof Uint8Array)) throw new Error('A document sends only binary frames');
            onSend?.();
            conn.sent.push(data);
            conn.compressed.push(compress);
            return data.byteLength;
        },
        close(code, reason) {
            conn.closedWith = { code, reason };
            conn.readyState = WebSocket.CLOSED;
        },
        sendText: () => 0,
        sendBinary: () => 0,
        ping: () => 0,
        pong: () => 0,
        publish: () => 0,
        publishText: () => 0,
        publishBinary: () => 0,
        terminate() {},
        subscribe() {},
        unsubscribe() {},
        isSubscribed: () => false,
        cork() {
            throw new Error('A document never corks a socket');
        },
    };
    return conn;
}

// One sync-protocol frame, such as a step 1 or an update, on a plain ArrayBuffer, which is what WebSocket.send takes.
export function syncFrame(write: (encoder: encoding.Encoder) => void): Uint8Array<ArrayBuffer> {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, COLLAB_SYNC_MESSAGE);
    write(encoder);
    return new Uint8Array(encoding.toUint8Array(encoder));
}

// The frame a tab sends for an edit: the whole of `doc` as one sync update.
export function syncUpdateMessage(doc: Y.Doc): Uint8Array<ArrayBuffer> {
    return syncFrame((encoder) => syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc)));
}

// One awareness frame in the layout y-protocols' encodeAwarenessUpdate produces: a count, then per entry a client id, a
// clock and a state. So a test decides every value on the wire.
export function awarenessFrame(
    entries: { clientId: number; clock: number; state: unknown }[],
): Uint8Array<ArrayBuffer> {
    const update = encoding.createEncoder();
    encoding.writeVarUint(update, entries.length);
    for (const { clientId, clock, state } of entries) {
        encoding.writeVarUint(update, clientId);
        encoding.writeVarUint(update, clock);
        encoding.writeVarString(update, JSON.stringify(state));
    }
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, COLLAB_AWARENESS_MESSAGE);
    encoding.writeVarUint8Array(encoder, encoding.toUint8Array(update));
    return new Uint8Array(encoding.toUint8Array(encoder));
}
