import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    COLLAB_ACCESS_LOST_CLOSE,
    COLLAB_ACCESS_LOST_REASON,
    COLLAB_REFUSED_CLOSE,
    COLLAB_STORAGE_UNAVAILABLE_CLOSE,
    COLLAB_STORAGE_UNAVAILABLE_REASON,
} from '@workspace/lib/constants/collab';
import * as encoding from 'lib0/encoding';
import {
    messageYjsSyncStep1 as STEP1,
    messageYjsSyncStep2 as STEP2,
    messageYjsUpdate as UPDATE,
} from 'y-protocols/sync';
import * as Y from 'yjs';
import type { Stack } from '../client';
import { makeClient } from '../client';
import { clockOf, holds, openTab, readSync, rolledBack, syncMessage } from '../collab';

// The client tab's doc after a first sync from the server, as openTab leaves it.
function synced(server: Y.Doc): Y.Doc {
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    return client;
}

// What the collab route does with a sync frame: a step 1 is answered with the step 2 the server's doc gives it, an
// update is applied only on a socket with write.
function serve(server: Y.Doc, frame: Uint8Array, canWrite: boolean): Uint8Array | null {
    const sync = readSync(frame);
    if (sync === null) throw new Error('not a sync frame');
    if (sync.step === STEP1) return syncMessage(STEP2, Y.encodeStateAsUpdate(server, sync.payload));
    if (canWrite) Y.applyUpdate(server, sync.payload);
    return null;
}

function answerTo(server: Y.Doc, frame: Uint8Array, canWrite = true): Uint8Array {
    const reply = serve(server, frame, canWrite);
    const sync = reply && readSync(reply);
    if (!sync || sync.step !== STEP2) throw new Error('no step 2');
    return sync.payload;
}

test('a step 1 rolled back to before a change holds it only once the server applied it', () => {
    const server = new Y.Doc();
    server.getMap('m').set('seed', 1);
    const client = synced(server);
    const from = clockOf(client);
    const before = Y.encodeStateVector(client);
    client.getMap('m').set('marker', 'dm0x1');
    const to = clockOf(client);
    const update = syncMessage(UPDATE, Y.encodeStateAsUpdate(client, before));
    const ask = syncMessage(STEP1, rolledBack(client, from));

    expect(holds(answerTo(server, ask), client.clientID, to)).toBe(false);
    serve(server, update, false);
    expect(holds(answerTo(server, ask), client.clientID, to)).toBe(false);
    serve(server, update, true);
    expect(holds(answerTo(server, ask), client.clientID, to)).toBe(true);
    expect(server.getMap('m').get('marker')).toBe('dm0x1');
    // The plain state vector already counts the change, so its answer holds nothing of it.
    expect(holds(answerTo(server, syncMessage(STEP1, Y.encodeStateVector(client))), client.clientID, to)).toBe(false);
});

test('a later change is held only up to the clock it reached', () => {
    const server = new Y.Doc();
    const client = synced(server);
    const send = () => {
        const before = Y.encodeStateVector(client);
        client.getMap('m').set(`k${clockOf(client)}`, 1);
        serve(server, syncMessage(UPDATE, Y.encodeStateAsUpdate(client, before)), true);
    };
    send();
    const from = clockOf(client);
    client.getMap('m').set('unsent', 1);
    const ask = syncMessage(STEP1, rolledBack(client, 0));
    expect(holds(answerTo(server, ask), client.clientID, from)).toBe(true);
    expect(holds(answerTo(server, ask), client.clientID, clockOf(client))).toBe(false);
});

test('a frame that is no sync message reads as null', () => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 100);
    encoding.writeVarString(encoder, 'epoch');
    expect(readSync(encoding.toUint8Array(encoder))).toBeNull();
    expect(readSync(new Uint8Array([1, 1, 0]))).toBeNull();
    expect(readSync(syncMessage(UPDATE, new Uint8Array([7])))).toEqual({ step: UPDATE, payload: new Uint8Array([7]) });
});

// A stand-in for the collab route over a real socket. It speaks first, as the route does, with the epoch, a heartbeat
// and its own step 1. Path `late` applies an update after it has answered the step 1 behind it, `closer` hangs up on
// an update, `revoked` drops an update and closes as access lost a moment later, as the route does after a revoke,
// `refused` closes at once, `busy` closes as a store that is down does and `denied` as access lost does.
const docs = new Map<string, Y.Doc>();
const REFUSALS: Record<string, { code: number; reason: string } | undefined> = {
    refused: { code: COLLAB_REFUSED_CLOSE, reason: 'Failed to open document' },
    busy: { code: COLLAB_STORAGE_UNAVAILABLE_CLOSE, reason: COLLAB_STORAGE_UNAVAILABLE_REASON },
    denied: { code: COLLAB_ACCESS_LOST_CLOSE, reason: COLLAB_ACCESS_LOST_REASON },
};
const server = Bun.serve<{ mode: string }>({
    port: 0,
    fetch(request, srv) {
        const mode = new URL(request.url).pathname.split('/').at(-1) ?? '';
        if (request.headers.get('X-Real-IP') !== '198.18.0.10') return new Response('no address', { status: 400 });
        return srv.upgrade(request, { data: { mode } }) ? undefined : new Response('no upgrade', { status: 400 });
    },
    websocket: {
        open(ws) {
            const refusal = REFUSALS[ws.data.mode];
            if (refusal) return ws.close(refusal.code, refusal.reason);
            const doc = docs.get(ws.data.mode) ?? new Y.Doc();
            docs.set(ws.data.mode, doc);
            const epoch = encoding.createEncoder();
            encoding.writeVarUint(epoch, 100);
            encoding.writeVarString(epoch, 'e1');
            ws.send(encoding.toUint8Array(epoch));
            ws.send(new Uint8Array([1, 1, 0]));
            ws.send(syncMessage(STEP1, Y.encodeStateVector(doc)));
        },
        message(ws, message) {
            if (typeof message === 'string') return;
            const doc = docs.get(ws.data.mode) ?? new Y.Doc();
            const sync = readSync(message);
            if (sync?.step === STEP1) ws.send(syncMessage(STEP2, Y.encodeStateAsUpdate(doc, sync.payload)));
            else if (ws.data.mode === 'closer') ws.close(1011, 'gone');
            else if (ws.data.mode === 'revoked')
                setTimeout(() => ws.close(COLLAB_ACCESS_LOST_CLOSE, COLLAB_ACCESS_LOST_REASON), 200);
            else if (sync) setTimeout(() => Y.applyUpdate(doc, sync.payload), ws.data.mode === 'late' ? 300 : 0);
        },
    },
});
afterAll(() => server.stop(true));

const stack: Stack = {
    run: 'test',
    base: `http://localhost:${server.port}`,
    origin: 'https://localhost',
    api: '',
    minio: '',
    postfix: '',
    dovecot: '',
    imapsPort: 0,
    adminEmail: '',
    adminPassword: '',
    s3: { endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretAccessKey: '', region: '' },
};
const dir = mkdtempSync(join(tmpdir(), 'soak-collab-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const client = makeClient({
    dir,
    stack,
    name: 'u0',
    ip: '198.18.0.10',
    ratePerMin: 1000,
});
const at = (pathId: string) => ({ ownerId: 'o', mountId: 'm', pathId });

test('a tab syncs, and a change the server applies late is acknowledged once it has', async () => {
    const seeded = new Y.Doc();
    seeded.getMap('m').set('seed', 'here');
    docs.set('late', seeded);
    const tab = await openTab(client, at('late'));
    if ('failed' in tab) throw new Error(tab.failed);
    expect(tab.doc.getMap('m').get('seed')).toBe('here');
    expect(await tab.write((doc) => doc.getMap('m').set('marker', 'dm0x1'), true)).toBe('acked');
    expect(seeded.getMap('m').get('marker')).toBe('dm0x1');
    expect(await tab.write((doc) => doc.getMap('m').set('dropped', 'dm0x2'), false)).toBe('sent');
    tab.close();
});

test('a socket that closes before the answer leaves the change unacknowledged', async () => {
    const tab = await openTab(client, at('closer'));
    if ('failed' in tab) throw new Error(tab.failed);
    expect(await tab.write((doc) => doc.getMap('m').set('marker', 'dm0x3'), true)).toBe('closed');
});

test('a tab whose access the server revoked keeps a dropped change unacknowledged and ends with the close it sent', async () => {
    const tab = await openTab(client, at('revoked'));
    if ('failed' in tab) throw new Error(tab.failed);
    const sent = Date.now();
    expect(await tab.write((doc) => doc.getMap('m').set('marker', 'dm0x4'), true)).toBe('closed');
    const ended = await tab.ended;
    expect(ended).toMatchObject({ code: COLLAB_ACCESS_LOST_CLOSE, status: 403 });
    expect(ended.at).toBeGreaterThanOrEqual(sent + 150);
    expect(docs.get('revoked')?.getMap('m').get('marker')).toBeUndefined();
});

test('a refused open says how it closed, with the status its close code stands for', async () => {
    expect(await openTab(client, at('refused'))).toEqual({
        failed: `closed ${COLLAB_REFUSED_CLOSE} Failed to open document`,
        status: 400,
    });
    expect(await openTab(client, at('busy'))).toEqual({ failed: 'closed 1013 storage-unavailable', status: 503 });
    expect(await openTab(client, at('denied'))).toEqual({ failed: 'closed 4403 access-lost', status: 403 });
});
