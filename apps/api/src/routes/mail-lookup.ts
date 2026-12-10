// Postfix asks the API who is behind an address on the mail domain over socketmap, its lookup protocol of netstrings
// on a TCP port: each request names a map and an address, and lookupRecipient answers it, one reply per request and in
// their order. Like the internal routes it answers only a caller on a trusted network, such as the mail container, and
// the port is not published. startMailLookup opens it at boot on an install that runs the bundled Postfix.

import type { Socket, SocketHandler, TCPSocketListener } from 'bun';
import { isIpTrusted } from '../lib/auth/trusted-networks';
import { lookupRecipient } from '../lib/mail/recipient-lookup';

// Fixed, because Postfix's socketmap tables name it.
const MAIL_LOOKUP_PORT = 8001;

// Postfix sends at most 10 000 bytes of address, plus the map's name.
const MAX_REQUEST_BYTES = 10_100;
const LENGTH_PREFIX = /^(\d{1,5}):/;
const COMMA = 0x2c;

// Postfix drops a connection after 5 idle seconds, so a peer silent this long is gone, such as one that crashed.
const IDLE_TIMEOUT_SECONDS = 60;

// What arrived and is not yet a whole request, the replies the socket has not taken yet, and the lookups in order.
type Connection = { received: Buffer; unsent: Buffer; replies: Promise<void> };

type Frame = { request: string; rest: Buffer } | 'partial' | 'malformed';

// A malformed request ends the connection without a reply; Postfix connects again and answers the sender 4xx.
export const mailLookupSocket: SocketHandler<Connection> = {
    open(socket) {
        if (!isIpTrusted(socket.remoteAddress)) {
            console.warn(`[mail-lookup] refused ${socket.remoteAddress}, which is on no trusted network`);
            socket.terminate();
            return;
        }
        socket.data = { received: Buffer.alloc(0), unsent: Buffer.alloc(0), replies: Promise.resolve() };
        socket.timeout(IDLE_TIMEOUT_SECONDS);
    },
    data(socket, bytes) {
        const connection = socket.data;
        connection.received = Buffer.concat([connection.received, bytes]);
        for (let frame = readFrame(connection.received); frame !== 'partial'; frame = readFrame(connection.received)) {
            if (frame === 'malformed') {
                console.warn(`[mail-lookup] closed ${socket.remoteAddress}, which sent a malformed request`);
                socket.terminate();
                return;
            }
            connection.received = frame.rest;
            const { request } = frame;
            connection.replies = connection.replies.then(async () => {
                const reply = await answer(request);
                connection.unsent = Buffer.concat([
                    connection.unsent,
                    Buffer.from(`${Buffer.byteLength(reply)}:${reply},`),
                ]);
                flush(socket);
            });
        }
    },
    // A long expansion may not fit the socket's buffer at once.
    drain(socket) {
        flush(socket);
    },
    // Bun only reports the silence; the connection stays open until it is ended.
    timeout(socket) {
        socket.end();
    },
    error(socket, error) {
        console.error(`[mail-lookup] the connection from ${socket.remoteAddress} failed:`, error);
    },
};

// Exits when the port is taken, because a throw here would leave the API serving the web app while every mail that
// arrives waits for an answer.
export function startMailLookup(): TCPSocketListener<Connection> {
    try {
        return Bun.listen({ hostname: '0.0.0.0', port: MAIL_LOOKUP_PORT, socket: mailLookupSocket });
    } catch (error) {
        console.error(`[mail-lookup] Eigen does not start, because port ${MAIL_LOOKUP_PORT} can't be opened:`, error);
        process.exit(1);
    }
}

function readFrame(received: Buffer): Frame {
    const head = received.subarray(0, 6).toString('latin1');
    const prefix = LENGTH_PREFIX.exec(head);
    if (!prefix) return /^\d{0,5}$/.test(head) ? 'partial' : 'malformed';
    const length = Number(prefix[1]);
    if (length > MAX_REQUEST_BYTES) return 'malformed';
    const start = prefix[0].length;
    const end = start + length;
    if (received.length <= end) return 'partial';
    if (received[end] !== COMMA) return 'malformed';
    return { request: received.subarray(start, end).toString(), rest: received.subarray(end + 1) };
}

// An error is TEMP, so Postfix answers 4xx and the sender tries again; an answer of not found would bounce the mail.
async function answer(request: string): Promise<string> {
    const space = request.indexOf(' ');
    const map = space < 0 ? request : request.slice(0, space);
    try {
        return await lookupRecipient(map, space < 0 ? '' : request.slice(space + 1));
    } catch (error) {
        console.error(`[mail-lookup] the ${map} lookup failed:`, error);
        return `TEMP the ${map} lookup failed`;
    }
}

function flush(socket: Socket<Connection>): void {
    const written = socket.write(socket.data.unsent);
    if (written > 0) socket.data.unsent = socket.data.unsent.subarray(written);
}
