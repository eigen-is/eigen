import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { COLLAB_REFUSED_CLOSE, COLLAB_STORAGE_UNAVAILABLE_CLOSE } from '@workspace/lib/constants/collab';
import type { DrivePath } from '@workspace/lib/types/drive';
import * as decoding from 'lib0/decoding';
import { evictHome } from '../../lib/home/get-home';
import type { TestUser } from '../setup';
import { driveGet, drivePost, driveTrash, freshUser, getTestContext, listenOnPort, stopListening } from '../setup';
import { eventually } from '../wait-test-helpers';

// A socket the Home's teardown closes reaches the route's close handler after the document has dropped
// every connection. Needs a real listening server.

let user: TestUser;
let url: string;
let socketBase: string;
let rootId: string;
let docId: string;

beforeAll(async () => {
    await getTestContext();
    user = await freshUser('Close Log');
    const mountId = 'default';
    const root = await driveGet<DrivePath>(user.sessionToken, user.id, mountId, 'root');
    const doc = await drivePost<DrivePath>(user.sessionToken, user.id, mountId, `folder/${root.id}/create/doc`, {
        fileName: 'Close log probe',
    });
    rootId = root.id;
    docId = doc.id;
    const port = listenOnPort();
    socketBase = `ws://localhost:${port}/ws/collab/${user.id}/${mountId}`;
    url = `${socketBase}/${doc.id}`;
});

afterAll(async () => {
    await stopListening();
});

function openSocket(socketUrl: string): WebSocket {
    // Bun's WebSocket takes headers, which the DOM type the compiler sees does not know.
    return Reflect.construct(WebSocket, [
        socketUrl,
        { headers: { cookie: `better-auth.session_token=${user.sessionToken}` } },
    ]);
}

describe('collab close log', () => {
    test('a socket closed by the Home teardown logs no negative connection count', async () => {
        const ws = openSocket(url);
        ws.binaryType = 'arraybuffer';
        let synced = false;
        let closed = false;
        ws.onmessage = ({ data }) => {
            if (!(data instanceof ArrayBuffer)) return;
            const decoder = decoding.createDecoder(new Uint8Array(data));
            if (decoding.readVarUint(decoder) === 0 && decoding.readVarUint(decoder) === 0) synced = true;
        };
        ws.onclose = () => {
            closed = true;
        };
        await eventually(() => synced, 'the socket to sync', 10_000);

        const logs = spyOn(console, 'log');
        try {
            await evictHome(user.id);
            await eventually(() => closed, 'the socket to close', 10_000);
            await eventually(
                () => logs.mock.calls.some(([line]) => String(line).startsWith('[collab] close ')),
                'the close log line',
                10_000,
            );
            const closeLines = logs.mock.calls
                .map(([line]) => String(line))
                .filter((l) => l.startsWith('[collab] close '));
            expect(closeLines).toEqual([
                `[collab] close path=${docId} code=${COLLAB_STORAGE_UNAVAILABLE_CLOSE} connections=0`,
            ]);
        } finally {
            logs.mockRestore();
        }
    });

    // y-websocket reconnects to a trashed document again and again, and each refusal is expected.
    test('an expected refusal logs one line with its status, and no stack', async () => {
        const doc = await drivePost<DrivePath>(user.sessionToken, user.id, 'default', `folder/${rootId}/create/doc`, {
            fileName: 'Trashed log probe',
        });
        await driveTrash(user.sessionToken, user.id, 'default', [doc.id]);

        const errors = spyOn(console, 'error');
        const logs = spyOn(console, 'log');
        try {
            const ws = openSocket(`${socketBase}/${doc.id}`);
            const closed = await new Promise<number>((resolve) => {
                ws.onclose = ({ code }) => resolve(code);
            });
            expect(closed).toBe(COLLAB_REFUSED_CLOSE);
            const refusals = logs.mock.calls.map(([line]) => String(line)).filter((l) => l.includes('refused'));
            expect(refusals).toEqual([`[collab] open refused path=${doc.id} status=404: File is in trash`]);
            expect(errors.mock.calls.some(([line]) => String(line).startsWith('Error opening collab session'))).toBe(
                false,
            );
        } finally {
            errors.mockRestore();
            logs.mockRestore();
        }
    });
});
