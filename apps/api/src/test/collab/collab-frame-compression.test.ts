import { beforeAll, describe, expect, test } from 'bun:test';
import { COLLAB_SYNC_MESSAGE } from '@workspace/lib/constants/collab';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { getHome } from '../../lib/home/get-home';
import { makeSpyConn, syncUpdateMessage } from '../collab-test-helpers';
import type { TestContext } from '../setup';
import { driveGet, drivePost, firstMountId, getTestContext } from '../setup';

function updateFrame(text: string): Uint8Array {
    const doc = new Y.Doc();
    doc.getMap('state').set(crypto.randomUUID(), text);
    const frame = syncUpdateMessage(doc);
    doc.destroy();
    return frame;
}

// What a fresh y-websocket client sends: sync step 1 with an empty state vector.
function syncStep1Frame(): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, COLLAB_SYNC_MESSAGE);
    syncProtocol.writeSyncStep1(encoder, new Y.Doc());
    return encoding.toUint8Array(encoder);
}

describe('Collab frame compression', () => {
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
            { fileName: 'Frame Compression Doc' },
        );
        docId = doc.id;
    });

    test('large frames go out compressed, small ones raw', async () => {
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(aliceMountId, docId);
        const writer = makeSpyConn();
        const peer = makeSpyConn();
        collab.subscribe(home.user, writer);
        collab.subscribe(home.user, peer);
        try {
            // Bun negotiates permessage-deflate but deflates a frame only when send() gets compress=true.
            const before = peer.compressed.length;
            await collab.handleMessage(writer, updateFrame('x'.repeat(64 * 1024)), async () => true);
            await collab.handleMessage(writer, updateFrame('y'), async () => true);
            expect(peer.compressed.slice(before)).toEqual([true, false]);

            const joiner = makeSpyConn();
            collab.subscribe(home.user, joiner);
            const joined = joiner.sent.length;
            await collab.handleMessage(joiner, syncStep1Frame(), async () => true);
            expect(joiner.sent.slice(joined)).toHaveLength(1);
            expect(joiner.sent[joined].byteLength).toBeGreaterThan(64 * 1024);
            expect(joiner.compressed[joined]).toBe(true);
            collab.unsubscribe(joiner);
        } finally {
            collab.unsubscribe(writer);
            collab.unsubscribe(peer);
        }
    });
});
