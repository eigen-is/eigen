import { beforeAll, describe, expect, test } from 'bun:test';
import { connect } from 'node:net';
import { constants, inflateRawSync } from 'node:zlib';
import { COLLAB_SYNC_MESSAGE } from '@workspace/lib/constants/collab';
import type { ServerWebSocket } from 'bun';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';

import { getTestContext } from '../setup';

// Regression net for collab/Yjs audit finding #5 (deep-dive doc removed — see git history): app.ts
// must keep an explicit maxPayloadLength on the root websocket config — Bun's
// default is 16 MB, enforced on RECEIVED (client→server) frames against the
// DECODED size, and perMessageDeflate does not raise the ceiling (verified: a
// fully-compressible 17 MB message on a deflate-negotiated socket is still
// killed). Outgoing server→client frames (the initial-sync whole-state
// syncStep2) are NOT limited.
//
// The oversized client→server frame measured here is a whole workbook's JSON in
// ONE Yjs update = ONE WS frame, which rides ~48 bytes above the JSON size. Any
// large client update can reach that size. Measured with full cell JSON: ~2.9 MB
// @ 26k cells, ~16.7 MB @ 150k cells, ~44.5 MB @ 400k cells (the ~48 MB case
// blob-codec.ts documents from production). When the frame is killed, the
// client sees an abnormal close (1006) and its update is lost.
//
// These tests pin the contract through the exact websocket options app.ts
// passes to Bun.serve (Elysia forwards app.config.websocket verbatim).

// The options app.ts hands Bun.serve. Elysia types them with its own socket, which Bun's handlers don't accept.
async function appWebSocketOptions() {
    const { perMessageDeflate, maxPayloadLength, backpressureLimit, closeOnBackpressureLimit } =
        (await getTestContext()).app.config.websocket ?? {};
    return { perMessageDeflate, maxPayloadLength, backpressureLimit, closeOnBackpressureLimit };
}
type AppWebSocketOptions = Awaited<ReturnType<typeof appWebSocketOptions>>;

// The frame y-websocket sends for one update that carries the whole workbook
// JSON inside state.snapshot.
function sheetFlushFrame(jsonBytes: number): Uint8Array<ArrayBuffer> {
    const doc = new Y.Doc();
    let update: Uint8Array | undefined;
    doc.on('update', (u: Uint8Array) => {
        update = u;
    });
    doc.transact(() => {
        doc.getMap('state').set('snapshot', 'c'.repeat(jsonBytes));
    });
    doc.destroy();
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, COLLAB_SYNC_MESSAGE);
    syncProtocol.writeUpdate(encoder, update!);
    const encoded = encoding.toUint8Array(encoder);
    // Re-back on a plain ArrayBuffer: WebSocket.send wants BufferSource.
    const frame = new Uint8Array(encoded.byteLength);
    frame.set(encoded);
    return frame;
}

type WireResult = { delivered: number | null; closeCode: number | null };

// Round-trip a frame through a Bun.serve running the given websocket options.
// c2s: client sends, server acks receipt; s2c: server sends on open, client
// reports what arrived. Resolves on the socket close either way.
async function throughWebSocket(
    wsOptions: AppWebSocketOptions,
    frame: Uint8Array<ArrayBuffer>,
    direction: 'c2s' | 's2c',
): Promise<WireResult> {
    let delivered: number | null = null;
    const server = Bun.serve({
        port: 0,
        fetch(req, srv) {
            if (srv.upgrade(req)) return;
            return new Response(null, { status: 400 });
        },
        websocket: {
            ...wsOptions,
            open(ws: { send: (d: Uint8Array) => void }) {
                if (direction === 's2c') ws.send(frame);
            },
            message(ws: { send: (d: string) => void }, message: string | Uint8Array) {
                delivered = typeof message === 'string' ? message.length : message.byteLength;
                ws.send('ack');
            },
        },
    });

    const closeCode = await new Promise<number | null>((resolve) => {
        const ws = new WebSocket(`ws://localhost:${server.port}`);
        ws.binaryType = 'arraybuffer';
        const timer = setTimeout(() => {
            try {
                ws.close();
            } catch {}
            resolve(null);
        }, 20_000);
        ws.onopen = () => {
            if (direction === 'c2s') ws.send(frame);
        };
        ws.onmessage = (ev) => {
            if (direction === 's2c') delivered = (ev.data as ArrayBuffer).byteLength;
            ws.close(1000, 'done');
        };
        ws.onclose = (ev) => {
            clearTimeout(timer);
            resolve(ev.code);
        };
    });

    server.stop(true);
    return { delivered, closeCode };
}

describe('Collab WS payload limits (audit finding #5)', () => {
    let appWsOptions: AppWebSocketOptions;

    beforeAll(async () => {
        // The seam Elysia hands to Bun.serve — only root-instance config counts.
        appWsOptions = await appWebSocketOptions();
    });

    test('a mid-size sheet flush frame (4 MB) is delivered under the app websocket config', async () => {
        const frame = sheetFlushFrame(4 * 1024 * 1024);
        const result = await throughWebSocket(appWsOptions, frame, 'c2s');
        expect(result.delivered).toBe(frame.byteLength);
        expect(result.closeCode).toBe(1000);
    }, 30_000);

    test('the initial-sync direction (server→client whole state) is not payload-limited', async () => {
        const frame = sheetFlushFrame(20 * 1024 * 1024);
        const result = await throughWebSocket(appWsOptions, frame, 's2c');
        expect(result.delivered).toBe(frame.byteLength);
    }, 30_000);

    // The finding itself: a ~150k-cell sheet's whole-workbook frame (>16 MB)
    // must survive the app websocket config. Under Bun's 16 MB default this
    // killed the socket (abnormal 1006 close) and the update was lost — RED
    // until app.ts set maxPayloadLength sized for the documented ~48 MB worst
    // case (128 MB).
    test('a large sheet flush frame (20 MB) must survive the app websocket config', async () => {
        const frame = sheetFlushFrame(20 * 1024 * 1024);
        const result = await throughWebSocket(appWsOptions, frame, 'c2s');
        expect(result.delivered).toBe(frame.byteLength);
        expect(result.closeCode).toBe(1000);
    }, 30_000);
});

// A client that completes the upgrade and then stops reading, so everything the server sends after that piles up in
// its send buffer. Resolves with the server's close code.
async function toStalledClient(
    wsOptions: AppWebSocketOptions,
    sendOnOpen: (ws: ServerWebSocket<undefined>) => void,
): Promise<number> {
    const closed = Promise.withResolvers<number>();
    const server = Bun.serve({
        port: 0,
        fetch(req, srv) {
            if (srv.upgrade(req)) return;
            return new Response(null, { status: 400 });
        },
        websocket: {
            ...wsOptions,
            open: sendOnOpen,
            message() {},
            close(_ws, code) {
                closed.resolve(code);
            },
        },
    });
    const socket = connect(Number(server.url.port), '127.0.0.1', () => {
        socket.write(
            'GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
                'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
        );
    });
    socket.once('data', () => socket.pause());
    try {
        return await closed.promise;
    } finally {
        socket.destroy();
        server.stop(true);
    }
}

// Random bytes, so a negotiated deflate could not shrink what the buffer holds.
function incompressible(bytes: number): Uint8Array {
    return crypto.getRandomValues(new Uint8Array(bytes));
}

describe('Collab WS backpressure', () => {
    let appWsOptions: AppWebSocketOptions;

    beforeAll(async () => {
        appWsOptions = await appWebSocketOptions();
    });

    // Bun's default drops every frame past the limit and keeps the socket open, so the client silently misses edits.
    // Closed, it reconnects and the sync handshake heals both sides.
    test('a socket that stops reading is closed once its send buffer is full, never left open dropping frames', async () => {
        const chunk = incompressible(1024 * 1024);
        let dropped = false;
        const code = await toStalledClient(appWsOptions, (ws) => {
            for (let i = 0; i < 400 && !dropped; i++) dropped = ws.send(chunk) === 0;
        });
        expect(dropped).toBe(true);
        expect(code).toBe(1006);
    });

    // A large document's first sync sits in the buffer while the client downloads it; the frames that follow it,
    // such as a peer's edit, must not close the socket.
    test("a whole-state sync over Bun's 16 MB default still lets the next frame through", async () => {
        let next: number | null = null;
        await toStalledClient(appWsOptions, (ws) => {
            ws.send(incompressible(24 * 1024 * 1024));
            next = ws.send(incompressible(1024));
            ws.terminate();
        });
        expect(next).not.toBe(0);
    });
});

// The first frame the server sends, read raw off a socket that offers permessage-deflate the way Safari does.
async function firstServerFrame(port: number): Promise<{ rsv1: boolean; payload: Buffer }> {
    const frame = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const socket = connect(port, '127.0.0.1', () => {
            socket.write(
                'GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
                    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n' +
                    'Sec-WebSocket-Extensions: permessage-deflate\r\n\r\n',
            );
        });
        socket.on('data', (chunk) => {
            chunks.push(chunk);
            const received = Buffer.concat(chunks);
            const body = received.subarray(received.indexOf('\r\n\r\n') + 4);
            if (body.length < 4) return;
            const length = (body[1] & 0x7f) === 126 ? body.readUInt16BE(2) : body[1] & 0x7f;
            const headerLength = (body[1] & 0x7f) === 126 ? 4 : 2;
            if (body.length < headerLength + length) return;
            socket.destroy();
            resolve(body.subarray(0, headerLength + length));
        });
        socket.on('error', reject);
    });
    const headerLength = (frame[1] & 0x7f) === 126 ? 4 : 2;
    return { rsv1: (frame[0] & 0x40) !== 0, payload: frame.subarray(headerLength) };
}

describe('Collab WS deflate output', () => {
    // No frame may end the deflate stream (BFINAL). RFC 7692 allows it, but Safari (macOS and iOS) delivers
    // the message and then closes the connection, so a doc whose first sync frame is small enough to be
    // deflated whole (a state vector past ~170 clients) would never load there. Bun's shared compressor
    // (`perMessageDeflate: true`) stopped doing this in 1.4.4; this fails on an older Bun.
    test('a deflated frame leaves the deflate stream open', async () => {
        const appWsOptions = await appWebSocketOptions();
        const frame = sheetFlushFrame(2048);
        const server = Bun.serve({
            port: 0,
            fetch(req, srv) {
                if (srv.upgrade(req)) return;
                return new Response(null, { status: 400 });
            },
            websocket: {
                ...appWsOptions,
                open(ws: { send: (d: Uint8Array, compress: boolean) => void }) {
                    ws.send(frame, true);
                },
                message() {},
            },
        });
        try {
            const { rsv1, payload } = await firstServerFrame(Number(server.url.port));
            expect(rsv1).toBe(true);
            // Inflating on its own throws only when no block carried BFINAL.
            expect(() => inflateRawSync(payload)).toThrow();
            const inflated = inflateRawSync(Buffer.concat([payload, Buffer.from([0x00, 0x00, 0xff, 0xff])]), {
                finishFlush: constants.Z_SYNC_FLUSH,
            });
            expect(inflated.equals(frame)).toBe(true);
        } finally {
            server.stop(true);
        }
    });
});
