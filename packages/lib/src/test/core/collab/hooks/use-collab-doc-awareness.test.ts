// The people in a document stay after a short drop of the connection. It runs the real y-websocket provider on a socket
// the test drives, since what counts is the number y-protocols gives each state: a peer refuses a state whose number it
// has seen before.

import { afterAll, beforeEach, expect, test } from 'bun:test';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { COLLAB_AWARENESS_MESSAGE } from '../../../../constants/collab';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

class FakeSocket {
    public static readonly OPEN = 1;
    public static opened: FakeSocket[] = [];
    public readonly OPEN = 1;
    public readyState = 0;
    public sent: Uint8Array[] = [];
    public onopen: (() => void) | null = null;
    public onmessage: ((event: { data: Uint8Array }) => void) | null = null;
    public onclose: ((event: { code: number }) => void) | null = null;

    public constructor() {
        FakeSocket.opened.push(this);
    }

    public send(frame: Uint8Array) {
        this.sent.push(frame);
    }

    public close() {
        this.readyState = 3;
    }

    public open() {
        this.readyState = this.OPEN;
        this.onopen?.();
    }
}

const realWebSocket = globalThis.WebSocket;
Object.assign(globalThis, { WebSocket: FakeSocket });
installHappyDom();
afterAll(() => {
    globalThis.WebSocket = realWebSocket;
});

const { act } = await import('react');
const { QueryClient } = await import('@tanstack/react-query');
const { collabKeys } = await import('../../../../core/collab/hooks/keys');
const { useCollabDoc } = await import('../../../../core/collab/hooks/use-collab-doc');

const OPTIONS = { ownerId: 'owner', mountId: 'mount', pathId: 'doc-1' };
const ANNA_TAB = 7;

function awarenessFrame(clientId: number, clock: number, state: unknown): Uint8Array {
    const update = encoding.createEncoder();
    encoding.writeVarUint(update, 1);
    encoding.writeVarUint(update, clientId);
    encoding.writeVarUint(update, clock);
    encoding.writeVarString(update, JSON.stringify(state));
    const frame = encoding.createEncoder();
    encoding.writeVarUint(frame, COLLAB_AWARENESS_MESSAGE);
    encoding.writeVarUint8Array(frame, encoding.toUint8Array(update));
    return encoding.toUint8Array(frame);
}

// The number on each state this tab sent over a socket.
function sentClocks(socket: FakeSocket): number[] {
    return socket.sent.flatMap((frame) => {
        const decoder = decoding.createDecoder(frame);
        if (decoding.readVarUint(decoder) !== COLLAB_AWARENESS_MESSAGE) return [];
        const update = decoding.createDecoder(decoding.readVarUint8Array(decoder));
        decoding.readVarUint(update);
        decoding.readVarUint(update);
        return [decoding.readVarUint(update)];
    });
}

async function openDocument() {
    const client = new QueryClient();
    client.setQueryData(collabKeys.document(OPTIONS.ownerId, OPTIONS.mountId, OPTIONS.pathId), {
        canRead: true,
        canWrite: true,
        live: true,
        path: null,
        folderContents: null,
    });
    let provider: ReturnType<typeof useCollabDoc>['provider'] = null;
    const { unmount } = await renderHook(() => {
        provider = useCollabDoc(OPTIONS).provider;
    }, client);
    const live = () => {
        if (!provider) throw new Error('the hook made no provider');
        return provider;
    };
    const socket = () => {
        const last = FakeSocket.opened.at(-1);
        if (!last) throw new Error('the provider opened no socket');
        return last;
    };
    return {
        socket,
        people: () => [...live().awareness.getStates().keys()].filter((id) => id !== live().awareness.clientID),
        open: () => act(() => socket().open()),
        receive: (frame: Uint8Array) => act(() => socket().onmessage?.({ data: frame })),
        // The provider waits before it connects again, so the test asks it to at once.
        dropAndReopen: () =>
            act(() => {
                socket().onclose?.({ code: 1006 });
                live().connect();
                socket().open();
            }),
        unmount,
    };
}

beforeEach(() => {
    FakeSocket.opened = [];
});

test("a peer is back after this tab's connection dropped, though the peer sent nothing new", async () => {
    const tab = await openDocument();
    tab.open();
    tab.receive(awarenessFrame(ANNA_TAB, 5, { user: { name: 'Anna' } }));
    expect(tab.people()).toEqual([ANNA_TAB]);

    tab.dropAndReopen();
    expect(tab.people()).toEqual([]);
    tab.receive(awarenessFrame(ANNA_TAB, 5, { user: { name: 'Anna' } }));
    expect(tab.people()).toEqual([ANNA_TAB]);
    await tab.unmount();
});

test('this tab numbers its own state again after a drop, so the others take it', async () => {
    const tab = await openDocument();
    tab.open();
    const before = Math.max(...sentClocks(tab.socket()));

    tab.dropAndReopen();
    expect(Math.max(...sentClocks(tab.socket()))).toBeGreaterThan(before);
    await tab.unmount();
});
