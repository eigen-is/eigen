import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    COLLAB_ACCESS_LOST_CLOSE,
    COLLAB_ACCESS_LOST_REASON,
    COLLAB_EPOCH_MESSAGE,
    COLLAB_HOME_REPLACED_CLOSE,
    COLLAB_HOME_REPLACED_REASON,
    COLLAB_STORAGE_UNAVAILABLE_CLOSE,
    COLLAB_STORAGE_UNAVAILABLE_REASON,
} from '@workspace/lib/constants/collab';
import type { DrivePath } from '@workspace/lib/types/drive';
import * as decoding from 'lib0/decoding';
import { SERVER_RUNTIME_FILES } from '../../lib/config/paths';
import { getDataEpoch, rotateHomeDataEpoch } from '../../lib/home/data-epoch';
import { clearHomeRestoring, evictHome, markHomeRestoring } from '../../lib/home/get-home';
import type { TestContext } from '../setup';
import { driveGet, drivePost, firstMountId, getTestContext, listenOnPort, stopListening } from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { eventually } from '../wait-test-helpers';

// A tab that loaded a document before ./eigen restore holds state the restored data lacks, and its sync would merge it
// back. The epoch tells such a tab from one that was only offline: the open hands it out, and a reconnect that names
// another one is closed like a home replaced, so the tab reloads instead. It is the server's epoch, which ./eigen restore
// rotates, and the home's, which a restore of that home alone rotates. Needs a real listening server.

type Opened = { epoch: string | null; synced: boolean; close: { code: number; reason: string } | null };

let ctx: TestContext;
let ownerId: string;
let port: number;
let url: string;

// Reads frames until the server's sync step 1 or a close, noting the epoch frame and whether it came first.
function open(query = '', sessionToken = ctx.alice.user.sessionToken): Promise<Opened> {
    // Bun's WebSocket takes headers, which the DOM type the compiler sees does not know.
    const ws: WebSocket = Reflect.construct(WebSocket, [
        `${url}${query}`,
        { headers: { cookie: `better-auth.session_token=${sessionToken}` } },
    ]);
    ws.binaryType = 'arraybuffer';
    const opened: Opened = { epoch: null, synced: false, close: null };
    return new Promise((resolve, reject) => {
        ws.onmessage = ({ data }) => {
            if (!(data instanceof ArrayBuffer)) return;
            const decoder = decoding.createDecoder(new Uint8Array(data));
            const type = decoding.readVarUint(decoder);
            if (type === COLLAB_EPOCH_MESSAGE && !opened.synced) opened.epoch = decoding.readVarString(decoder);
            if (type === 0 && decoding.readVarUint(decoder) === 0) {
                opened.synced = true;
                ws.close();
                resolve(opened);
            }
        };
        ws.onclose = ({ code, reason }) => {
            opened.close = { code, reason };
            resolve(opened);
        };
        ws.onerror = (event) => reject(event);
    });
}

beforeAll(async () => {
    ctx = await getTestContext();
    ownerId = ctx.alice.user.id;
    const token = ctx.alice.user.sessionToken;
    const mountId = await firstMountId(token, ownerId);
    const root = await driveGet<DrivePath>(token, ownerId, mountId, 'root');
    const doc = await drivePost<DrivePath>(token, ownerId, mountId, `folder/${root.id}/create/doc`, {
        fileName: `Epoch probe ${crypto.randomUUID()}`,
    });
    port = listenOnPort();
    url = `ws://localhost:${port}/ws/collab/${ownerId}/${mountId}/${doc.id}`;
});

afterAll(async () => {
    await stopListening();
});

describe('Collab data epoch', () => {
    test('is kept in data/server/, so it outlives a restart', async () => {
        // The first use draws it and writes the file without waiting, so wait for the file.
        const epoch = getDataEpoch(ownerId);
        const file = join(TEST_DATA_DIR, 'server', SERVER_RUNTIME_FILES.epoch);
        await eventually(() => existsSync(file), 'the epoch file');
        expect(epoch).toStartWith(readFileSync(file, 'utf8'));
    });

    test('an open hands it out before the sync', async () => {
        const opened = await open();
        expect(opened.synced).toBe(true);
        expect(opened.epoch).toBe(getDataEpoch(ownerId));
    });

    test('a reconnect with the same epoch syncs, so an offline edit survives a restart', async () => {
        const opened = await open(`?epoch=${getDataEpoch(ownerId)}`);
        expect(opened.synced).toBe(true);
        expect(opened.epoch).toBe(getDataEpoch(ownerId));
    });

    test('a reconnect with another epoch is closed 1012 home-replaced before any sync', async () => {
        const opened = await open('?epoch=before-the-restore');
        expect(opened.synced).toBe(false);
        expect(opened.close).toEqual({ code: COLLAB_HOME_REPLACED_CLOSE, reason: COLLAB_HOME_REPLACED_REASON });
    });

    test("a restore of another home leaves this home's epoch, so its tabs sync on", async () => {
        const before = getDataEpoch(ownerId);
        await rotateHomeDataEpoch(ctx.bob.user.id);
        expect(getDataEpoch(ownerId)).toBe(before);
        const opened = await open(`?epoch=${before}`);
        expect(opened.synced).toBe(true);
    });

    test('a restore of this home rotates its epoch, so a tab from before reloads', async () => {
        const before = getDataEpoch(ownerId);
        await rotateHomeDataEpoch(ownerId);
        expect(getDataEpoch(ownerId)).not.toBe(before);
        const stale = await open(`?epoch=${before}`);
        expect(stale.synced).toBe(false);
        expect(stale.close).toEqual({ code: COLLAB_HOME_REPLACED_CLOSE, reason: COLLAB_HOME_REPLACED_REASON });
        const fresh = await open(`?epoch=${getDataEpoch(ownerId)}`);
        expect(fresh.synced).toBe(true);
    });

    test('a stale tab retries while the restore holds the home, and reloads only once it is done', async () => {
        const before = getDataEpoch(ownerId);
        markHomeRestoring(ownerId);
        await evictHome(ownerId);
        await rotateHomeDataEpoch(ownerId);
        const during = await open(`?epoch=${before}`);
        clearHomeRestoring(ownerId);
        expect(during.synced).toBe(false);
        expect(during.close).toEqual({
            code: COLLAB_STORAGE_UNAVAILABLE_CLOSE,
            reason: COLLAB_STORAGE_UNAVAILABLE_REASON,
        });
        const after = await open(`?epoch=${before}`);
        expect(after.synced).toBe(false);
        expect(after.close).toEqual({ code: COLLAB_HOME_REPLACED_CLOSE, reason: COLLAB_HOME_REPLACED_REASON });
    });

    test('a signed-in user who may not read the document is closed as access lost, with no epoch', async () => {
        const opened = await open(`?epoch=${getDataEpoch(ownerId)}`, ctx.bob.user.sessionToken);
        expect(opened.synced).toBe(false);
        expect(opened.epoch).toBeNull();
        expect(opened.close).toEqual({ code: COLLAB_ACCESS_LOST_CLOSE, reason: COLLAB_ACCESS_LOST_REASON });
    });
});
