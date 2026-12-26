// The people in a document stay after a short drop of the connection. It runs the real y-websocket provider on a socket
// the test drives, since what counts is the number y-protocols gives each state: a peer refuses a state whose number it
// has seen before. Each tab hears of the others over its own socket alone, also of a second tab of the same browser.

import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { COLLAB_AWARENESS_MESSAGE, COLLAB_EPOCH_MESSAGE } from '../../../../constants/collab';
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

// Two tabs of one browser, whose messages to each other arrive once the test delivers them, as a browser hands them over
// a moment later.
type Subscriber = (data: ArrayBuffer, origin: unknown) => void;
const channels = new Map<string, Set<Subscriber>>();
let posted: (() => void)[] = [];
const realChannel = { ...(await import('lib0/broadcastchannel')) };
mock.module('lib0/broadcastchannel', () => ({
    subscribe: (room: string, tab: Subscriber) => {
        channels.set(room, (channels.get(room) ?? new Set()).add(tab));
    },
    unsubscribe: (room: string, tab: Subscriber) => channels.get(room)?.delete(tab),
    publish: (room: string, data: ArrayBuffer, origin: unknown) => {
        posted.push(() => {
            for (const tab of channels.get(room) ?? []) tab(data, origin);
        });
    },
}));
afterAll(() => {
    globalThis.WebSocket = realWebSocket;
    mock.module('lib0/broadcastchannel', () => realChannel);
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

// Names the server's data epoch, after which the tabs of one browser talk to each other.
function epochFrame(): Uint8Array {
    const frame = encoding.createEncoder();
    encoding.writeVarUint(frame, COLLAB_EPOCH_MESSAGE);
    encoding.writeVarString(frame, 'epoch');
    return encoding.toUint8Array(frame);
}

// Whose state this tab sent over a socket, and the number on it.
function sentStates(socket: FakeSocket): { clientId: number; clock: number }[] {
    return socket.sent.flatMap((frame) => {
        const decoder = decoding.createDecoder(frame);
        if (decoding.readVarUint(decoder) !== COLLAB_AWARENESS_MESSAGE) return [];
        const update = decoding.createDecoder(decoding.readVarUint8Array(decoder));
        return Array.from({ length: decoding.readVarUint(update) }, () => {
            const sent = { clientId: decoding.readVarUint(update), clock: decoding.readVarUint(update) };
            decoding.readVarString(update);
            return sent;
        });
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
        const current = FakeSocket.opened.find((opened) => Object.is(opened, live().ws));
        if (!current) throw new Error('the provider has no socket');
        return current;
    };
    return {
        id: () => live().awareness.clientID,
        socket,
        people: () => [...live().awareness.getStates().keys()].filter((id) => id !== live().awareness.clientID),
        open: () => act(() => socket().open()),
        receive: (frame: Uint8Array) => act(() => socket().onmessage?.({ data: frame })),
        drop: () => act(() => socket().onclose?.({ code: 1006 })),
        // The provider waits before it connects again, so the test asks it to at once.
        reopen: () =>
            act(() => {
                live().connect();
                socket().open();
            }),
        unmount,
    };
}

const ANNA = awarenessFrame(ANNA_TAB, 5, { user: { name: 'Anna' } });

// A second tab of the same browser on the same document, with Anna in both.
async function openTwoTabs() {
    const tabs = [await openDocument(), await openDocument()] as const;
    for (const tab of tabs) {
        tab.open();
        tab.receive(epochFrame());
        tab.receive(ANNA);
    }
    deliver();
    for (const tab of tabs) expect(tab.people()).toContain(ANNA_TAB);
    return tabs;
}

function deliver() {
    act(() => {
        while (posted.length > 0) posted.shift()?.();
    });
}

beforeEach(() => {
    FakeSocket.opened = [];
    posted = [];
});

test("a peer is back after this tab's connection dropped, though the peer sent nothing new", async () => {
    const tab = await openDocument();
    tab.open();
    tab.receive(ANNA);
    expect(tab.people()).toEqual([ANNA_TAB]);

    tab.drop();
    tab.reopen();
    expect(tab.people()).toEqual([]);
    tab.receive(ANNA);
    expect(tab.people()).toEqual([ANNA_TAB]);
    await tab.unmount();
});

test('this tab numbers its own state again after a drop, so the others take it', async () => {
    const tab = await openDocument();
    tab.open();
    const before = Math.max(...sentStates(tab.socket()).map(({ clock }) => clock));

    tab.drop();
    tab.reopen();
    expect(Math.max(...sentStates(tab.socket()).map(({ clock }) => clock))).toBeGreaterThan(before);
    await tab.unmount();
});

test('both tabs of one browser have everyone back after both connections dropped at once', async () => {
    const tabs = await openTwoTabs();
    for (const tab of tabs) tab.drop();
    // Each tells the other that everyone is gone.
    deliver();
    for (const tab of tabs) {
        tab.reopen();
        tab.receive(ANNA);
        deliver();
    }
    for (const tab of tabs) expect(tab.people()).toContain(ANNA_TAB);
    for (const tab of tabs) await tab.unmount();
});

test('and after one dropped a moment before the other', async () => {
    const [first, second] = await openTwoTabs();
    first.drop();
    deliver();
    second.drop();
    deliver();
    for (const tab of [first, second]) {
        tab.reopen();
        tab.receive(ANNA);
        deliver();
    }
    for (const tab of [first, second]) {
        expect(tab.people()).toContain(ANNA_TAB);
        await tab.unmount();
    }
});

test('a tab keeps everyone while another tab of the same browser has no connection', async () => {
    const [first, second] = await openTwoTabs();
    first.drop();
    deliver();
    expect(first.people()).toEqual([]);
    expect(second.people()).toContain(ANNA_TAB);
    for (const tab of [first, second]) await tab.unmount();
});

// The server gives an awareness id to the connection that first sends it with a new number.
test("a tab never sends another tab's state over its own connection before the server had it", async () => {
    const [first, second] = await openTwoTabs();
    first.drop();
    deliver();
    first.reopen();
    deliver();
    expect(sentStates(first.socket()).map(({ clientId }) => clientId)).toContain(first.id());
    expect(sentStates(second.socket()).map(({ clientId }) => clientId)).not.toContain(first.id());
    for (const tab of [first, second]) await tab.unmount();
});
