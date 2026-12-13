import { beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { COLLAB_AWARENESS_MESSAGE, COLLAB_SYNC_MESSAGE } from '@workspace/lib/constants/collab';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { ServerWebSocket } from 'elysia/ws/bun';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { CollabDocument } from '../../lib/collab/collab-document';
import { getHome } from '../../lib/home/get-home';
import type { Home } from '../../lib/home/home';
import type { TestContext } from '../setup';
import { driveGet, drivePost, getTestContext } from '../setup';

// A document's Modified time moves for a content change only: opening and closing it leaves
// the row alone, and an edit the 60 s throttle skipped is stamped at close with its own time.

type SpyConn = ServerWebSocket<undefined> & { readyState: number; sent: Uint8Array[] };

function makeSpyConn(): SpyConn {
    const conn = {
        readyState: 1, // OPEN
        sent: [] as Uint8Array[],
        send(data: Uint8Array) {
            conn.sent.push(data);
        },
        close() {
            conn.readyState = 3;
        },
    };
    return conn as unknown as SpyConn;
}

// A sync frame as a y-websocket client sends it.
function syncFrame(write: (encoder: encoding.Encoder) => void): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, COLLAB_SYNC_MESSAGE);
    write(encoder);
    return encoding.toUint8Array(encoder);
}

function updateFrame(value: string): Uint8Array {
    const edit = new Y.Doc();
    edit.getMap('modified-touch-test').set('k', value);
    return syncFrame((encoder) => syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(edit)));
}

describe('CollabDocument Modified touch', () => {
    let ctx: TestContext;
    let home: Home;
    let mountId: string;
    let rootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = 'default';
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
        home = await getHome(ctx.alice.user.id);
    });

    async function openTouchedDoc(fileName: string) {
        const docPath = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/doc`,
            { fileName: `${fileName}-${crypto.randomUUID()}` },
        );
        const { path } = await home.drive.resolveFile(mountId, docPath.id);

        const touches: Date[] = [];
        const original = home.drive.touchUpdatedAt.bind(home.drive);
        home.drive.touchUpdatedAt = async (...args: Parameters<typeof original>) => {
            if (args[1] === path.id) touches.push(args[2]);
            return original(...args);
        };

        const doc = await CollabDocument.open(home.drive, path);
        const conn = makeSpyConn();
        doc.subscribe(home.user, conn);
        return {
            doc,
            conn,
            touches,
            restore: () => {
                home.drive.touchUpdatedAt = original;
            },
        };
    }

    test('a handshake and awareness without an update never touch, not even at close', async () => {
        const { doc, conn, touches, restore } = await openTouchedDoc('touch-handshake');
        try {
            // A writer's y-websocket handshake from an empty client doc: step 1, then step 2
            // against the server's state vector, then its presence.
            const client = new Y.Doc();
            await doc.handleMessage(
                conn,
                syncFrame((encoder) => syncProtocol.writeSyncStep1(encoder, client)),
                async () => true,
            );
            await doc.handleMessage(
                conn,
                syncFrame((encoder) => syncProtocol.writeSyncStep2(encoder, client, Y.encodeStateVector(doc.doc))),
                async () => true,
            );
            const awareness = new awarenessProtocol.Awareness(client);
            awareness.setLocalState({ user: { userId: home.user.id, name: home.user.name } });
            const presence = encoding.createEncoder();
            encoding.writeVarUint(presence, COLLAB_AWARENESS_MESSAGE);
            encoding.writeVarUint8Array(
                presence,
                awarenessProtocol.encodeAwarenessUpdate(awareness, [client.clientID]),
            );
            await doc.handleMessage(conn, encoding.toUint8Array(presence), async () => true);
            awareness.destroy();

            doc.unsubscribe(conn);
            doc.destruct();
            expect(touches).toHaveLength(0);
        } finally {
            restore();
            doc.destruct();
        }
    });

    test('an update from a read-only connection never touches', async () => {
        const { doc, conn, touches, restore } = await openTouchedDoc('touch-read-only');
        try {
            await doc.handleMessage(conn, updateFrame('dropped'), async () => false);
            expect(touches).toHaveLength(0);

            doc.destruct();
            expect(touches).toHaveLength(0);
        } finally {
            restore();
            doc.destruct();
        }
    });

    test('one update touches at once and adds no touch at close', async () => {
        const { doc, conn, touches, restore } = await openTouchedDoc('touch-single');
        try {
            await doc.handleMessage(conn, updateFrame('one'), async () => true);
            expect(touches).toHaveLength(1);

            doc.destruct();
            expect(touches).toHaveLength(1);
        } finally {
            restore();
            doc.destruct();
        }
    });

    test('an update inside the throttle is stamped at close with its own time', async () => {
        const { doc, conn, touches, restore } = await openTouchedDoc('touch-trailing');
        const start = Date.now();
        try {
            setSystemTime(start);
            await doc.handleMessage(conn, updateFrame('one'), async () => true);
            expect(touches).toHaveLength(1);

            setSystemTime(start + 1_000);
            await doc.handleMessage(conn, updateFrame('two'), async () => true);
            expect(touches).toHaveLength(1);

            // The linger puts the close well after the edit; the stamp must not move with it.
            setSystemTime(start + 30_000);
            doc.destruct();
            expect(touches).toHaveLength(2);
            expect(touches[0]?.getTime()).toBe(start);
            expect(touches[1]?.getTime()).toBe(start + 1_000);
        } finally {
            setSystemTime();
            restore();
            doc.destruct();
        }
    });

    test('a touch writes the time it is given to the row', async () => {
        const docPath = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/doc`,
            { fileName: `touch-stamp-${crypto.randomUUID()}` },
        );
        const stamp = new Date('2026-01-05T14:30:00Z');
        await home.drive.touchUpdatedAt(mountId, docPath.id, stamp);
        const { path } = await home.drive.resolveFile(mountId, docPath.id);
        expect(path.updatedAt.getTime()).toBe(stamp.getTime());
    });
});
