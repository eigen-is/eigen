import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { COLLAB_AWARENESS_MESSAGE, COLLAB_EPOCH_MESSAGE, COLLAB_SYNC_MESSAGE } from '@workspace/lib/constants/collab';
import * as decoding from 'lib0/decoding';
import type { Drive } from '../../lib/drive/drive';
import { getHome } from '../../lib/home';
import type { Mount } from '../../lib/mount/mount';
import type { User } from '../../lib/user';
import type { FakeS3Server } from '../fake-s3-server';
import type { FakeS3Mount } from '../fault-storage-helpers';
import { createFakeS3Mount, removeFakeS3Mount, settleContainer } from '../fault-storage-helpers';
import type { TestContext } from '../setup';
import { getTestContext, listenOnPort, stopListening } from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { eventually, present } from '../wait-test-helpers';

// Collab opens whose data.db comes over Bun's real S3 client from a fake S3; needs a listening server (app.handle() never upgrades).

const TEST_DIR = join(TEST_DATA_DIR, 'collab-open-from-s3');
const MOUNT_ID = 'collab-open-s3';

type CollabClient = { ws: WebSocket; frames: number[]; closed: Promise<{ code: number; reason: string }> };

let ctx: TestContext;
let drive: Drive;
let mount: Mount;
let user: User;
let fakeS3: FakeS3Server;
let s3: FakeS3Mount;
let ownerId: string;
let token: string;
let port: number;
let rootId: string;
const openedDocIds: string[] = [];

// Records the message type of every binary frame: heartbeat and presence (awareness), epoch, sync.
function openCollabClient(pathId: string): CollabClient {
    // Bun's WebSocket takes headers, which the DOM type the compiler sees does not know.
    const ws: WebSocket = Reflect.construct(WebSocket, [
        `ws://localhost:${port}/ws/collab/${ownerId}/${MOUNT_ID}/${pathId}`,
        { headers: { cookie: `better-auth.session_token=${token}` } },
    ]);
    ws.binaryType = 'arraybuffer';
    const frames: number[] = [];
    ws.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
            frames.push(decoding.readVarUint(decoding.createDecoder(new Uint8Array(event.data))));
        }
    };
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        ws.onclose = (event) => resolve({ code: event.code, reason: event.reason });
    });
    return { ws, frames, closed };
}

async function createDoc(name: string): Promise<{ docId: string; dataKey: string }> {
    const doc = await drive.create(MOUNT_ID, rootId, name, 'doc', user);
    openedDocIds.push(doc.id);
    await settleContainer(mount, doc.id);
    const dataDb = present(await mount.getChildByName(doc.id, 'data.db'), "the new document's data.db");
    return { docId: doc.id, dataKey: await mount.getStorageKey(dataDb.id) };
}

beforeAll(async () => {
    ctx = await getTestContext();
    ownerId = ctx.alice.user.id;
    token = ctx.alice.user.sessionToken;
    mkdirSync(TEST_DIR, { recursive: true });

    const home = await getHome(ownerId);
    s3 = await createFakeS3Mount(home, TEST_DIR, MOUNT_ID);
    ({ drive, mount, fake: fakeS3 } = s3);
    user = home.user;
    rootId = (await mount.getRootFolder()).id;

    port = listenOnPort();
});

afterAll(async () => {
    await stopListening();
    await removeFakeS3Mount(s3, openedDocIds);
    rmSync(TEST_DIR, { recursive: true, force: true });
});

describe('a stalled download', () => {
    test('keeps the socket open on the loading heartbeat, then syncs once the GET completes', async () => {
        const { docId, dataKey } = await createDoc('Stalled');
        fakeS3.faults.set(dataKey, 'stall-body');
        const client = openCollabClient(docId);
        try {
            await eventually(() => fakeS3.heldCount > 0, 'the GET to hang');
            await eventually(() => client.frames.length > 0, 'the first frame');
            expect(client.frames).toEqual([COLLAB_AWARENESS_MESSAGE]);
            expect(client.ws.readyState).toBe(WebSocket.OPEN);

            fakeS3.heal();
            await eventually(() => client.frames.includes(COLLAB_SYNC_MESSAGE), 'the sync message');
            expect(client.frames.slice(0, 3)).toEqual([
                COLLAB_AWARENESS_MESSAGE,
                COLLAB_EPOCH_MESSAGE,
                COLLAB_SYNC_MESSAGE,
            ]);
        } finally {
            fakeS3.heal();
            client.ws.close();
            await client.closed;
        }
    });

    test('is shared: two opens during the stall wait on one GET and get the same document', async () => {
        const { docId, dataKey } = await createDoc('Shared');
        const getsBefore = fakeS3.gets.get(dataKey) ?? 0;
        fakeS3.faults.set(dataKey, 'stall-body');
        const first = drive.getCollabDocument(MOUNT_ID, docId);
        try {
            await eventually(() => fakeS3.heldCount > 0, 'the GET to hang');
            const second = drive.getCollabDocument(MOUNT_ID, docId);
            fakeS3.heal();
            expect(await second).toBe(await first);
            expect(fakeS3.gets.get(dataKey)).toBe(getsBefore + 1);
        } finally {
            fakeS3.heal();
        }
    });
});
