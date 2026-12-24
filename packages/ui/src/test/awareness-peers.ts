// A document's presence without a server: a real y-websocket provider that never connects, and peers whose states a
// test sets, changes or takes away as y-protocols does when a message comes in, so a hook sees the same event. A
// changed state is a new object, as one read off the wire is.

import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import type { Follow } from '../components/collab';

export type PeerState = Record<string, unknown>;

export function offlinePresence(): WebsocketProvider {
    return new WebsocketProvider('ws://localhost:1', 'doc', new Y.Doc(), { connect: false });
}

// The states of any number of peers in one message, by their client id. Null is a peer who left.
export function receivePeers({ awareness }: WebsocketProvider, states: Record<number, PeerState | null>): void {
    const added: number[] = [];
    const updated: number[] = [];
    const removed: number[] = [];
    for (const [key, state] of Object.entries(states)) {
        const id = Number(key);
        if (state === null) {
            awareness.states.delete(id);
            removed.push(id);
        } else {
            (awareness.states.has(id) ? updated : added).push(id);
            awareness.states.set(id, structuredClone(state));
        }
    }
    awareness.emit('change', [{ added, updated, removed }, 'peer']);
}

// What useFollow answers while nobody follows anybody, for a component that takes it.
export const NO_FOLLOW: Follow = { follows: false, watchedId: null, publishes: false, onFrame: () => () => {} };
