// One simulated editor tab on a collab document: a WebSocket on the document's route that speaks y-websocket's sync
// messages, written here with lib0 so only one Yjs loads. A tab syncs the server's state into its Y.Doc and sends each
// local change as one update. The server never answers an update, so a change counts as acknowledged only once a sync
// step 2 holds it: a step 1 with the tab's own clock rolled back to before the change asks the server for exactly what
// it applied of it, and the server stores an update as it applies it. The Documents domain opens a tab per edit and
// per final read.

import { COLLAB_SYNC_MESSAGE } from '@workspace/lib/constants/collab';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import {
    messageYjsSyncStep1 as STEP1,
    messageYjsSyncStep2 as STEP2,
    messageYjsUpdate as UPDATE,
} from 'y-protocols/sync';
import * as Y from 'yjs';
import type { Client } from './lib';

// A cold open on the S3 drive downloads the document first.
const SYNC_TIMEOUT_MS = 60_000;
const ACK_TIMEOUT_MS = 60_000;
const ACK_RETRY_MS = 250;
const REMOTE = Symbol('remote');

// A copy on its own ArrayBuffer, which a WebSocket send takes.
export function syncMessage(step: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, COLLAB_SYNC_MESSAGE);
    encoding.writeVarUint(encoder, step);
    encoding.writeVarUint8Array(encoder, payload);
    return new Uint8Array(encoding.toUint8Array(encoder));
}

// Null for any frame but a sync message, such as the epoch or an awareness heartbeat.
export function readSync(frame: Uint8Array): { step: number; payload: Uint8Array } | null {
    const decoder = decoding.createDecoder(frame);
    if (decoding.readVarUint(decoder) !== COLLAB_SYNC_MESSAGE) return null;
    return { step: decoding.readVarUint(decoder), payload: decoding.readVarUint8Array(decoder) };
}

export function clockOf(doc: Y.Doc): number {
    return Y.decodeStateVector(Y.encodeStateVector(doc)).get(doc.clientID) ?? 0;
}

// The doc's state vector with its own client at `clock`.
export function rolledBack(doc: Y.Doc, clock: number): Uint8Array {
    const vector = Y.decodeStateVector(Y.encodeStateVector(doc));
    vector.set(doc.clientID, clock);
    return Y.encodeStateVector(vector);
}

// A step 2 answering a rolled-back step 1 lists the client's structs from that clock on, so it holds the change when
// they reach the clock after it.
export function holds(update: Uint8Array, client: number, clock: number): boolean {
    return Y.decodeUpdate(update).structs.some((s) => s.id.client === client && s.id.clock + s.length >= clock);
}

export type DocAt = { ownerId: string; mountId: string; pathId: string };

// `sent` is a change sent without waiting; `closed` and `timeout` leave it uncertain.
export type Outcome = 'acked' | 'sent' | 'closed' | 'timeout';

export type Tab = {
    doc: Y.Doc;
    write: (change: (doc: Y.Doc) => void, wait: boolean) => Promise<Outcome>;
    close: () => void;
};

// A synced tab, or why the socket closed or never synced.
export async function openTab(client: Client, at: DocAt): Promise<Tab | { failed: string }> {
    const doc = new Y.Doc();
    const ws = await client.socket(`/ws/collab/${at.ownerId}/${at.mountId}/${at.pathId}`);
    ws.binaryType = 'arraybuffer';
    let closed: string | null = null;
    const waiting: ((answer: Uint8Array | null) => void)[] = [];
    const opened = Promise.withResolvers<boolean>();
    ws.onopen = () => opened.resolve(true);
    ws.onclose = ({ code, reason }) => {
        closed = `closed ${code} ${reason}`.trim();
        opened.resolve(false);
        for (const resolve of waiting.splice(0)) resolve(null);
    };
    ws.onmessage = ({ data }) => {
        if (!(data instanceof ArrayBuffer)) return;
        const sync = readSync(new Uint8Array(data));
        if (sync === null || sync.step === STEP1) return;
        Y.applyUpdate(doc, sync.payload, REMOTE);
        if (sync.step === STEP2) for (const resolve of waiting.splice(0)) resolve(sync.payload);
    };

    // The next step 2 after a step 1 with this vector; null once the socket closed.
    function ask(vector: Uint8Array, ms: number): Promise<Uint8Array | null | 'timeout'> {
        if (closed !== null) return Promise.resolve(null);
        const answer = Promise.withResolvers<Uint8Array | null | 'timeout'>();
        waiting.push(answer.resolve);
        setTimeout(() => answer.resolve('timeout'), ms);
        ws.send(syncMessage(STEP1, vector));
        return answer.promise;
    }

    const timer = setTimeout(() => opened.resolve(false), SYNC_TIMEOUT_MS);
    const open = await opened.promise;
    clearTimeout(timer);
    const synced = open ? await ask(Y.encodeStateVector(doc), SYNC_TIMEOUT_MS) : null;
    if (!(synced instanceof Uint8Array)) {
        ws.close();
        return { failed: closed ?? (open ? 'no sync step 2' : 'no open') };
    }

    async function write(change: (doc: Y.Doc) => void, wait: boolean): Promise<Outcome> {
        const vector = Y.encodeStateVector(doc);
        const from = clockOf(doc);
        change(doc);
        const to = clockOf(doc);
        if (closed !== null) return 'closed';
        ws.send(syncMessage(UPDATE, Y.encodeStateAsUpdate(doc, vector)));
        if (!wait) return 'sent';
        const deadline = Date.now() + ACK_TIMEOUT_MS;
        while (Date.now() < deadline) {
            const answer = await ask(rolledBack(doc, from), deadline - Date.now());
            if (answer === null) return 'closed';
            if (answer !== 'timeout' && holds(answer, doc.clientID, to)) return 'acked';
            await Bun.sleep(ACK_RETRY_MS);
        }
        return 'timeout';
    }

    return { doc, write, close: () => ws.close() };
}
