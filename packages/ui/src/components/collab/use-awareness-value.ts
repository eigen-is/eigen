// What a host reads off its peers, such as the cursors a grid draws or the cards people are on, as a value that changes
// only when the answer does. Most messages of a peer, such as each move of their mouse, change nothing for a host whose
// render is heavy.

import { useEffect, useState } from 'react';
import type { WebsocketProvider } from 'y-websocket';

// As y-protocols hands them out: a state is whatever that peer's client sent.
type PeerStates = ReturnType<WebsocketProvider['awareness']['getStates']>;

// Everyone's state but this tab's own.
export function peerStates(awareness: WebsocketProvider['awareness']): PeerStates {
    const peers = new Map(awareness.getStates());
    peers.delete(awareness.clientID);
    return peers;
}

// The host memoizes `read`, since a new one starts over with nobody. It answers plain data, since two answers are
// compared as JSON.
export function useAwarenessValue<T>(provider: WebsocketProvider | null, read: (peers: PeerStates) => T): T {
    const [value, setValue] = useState<T>(() => read(new Map()));

    useEffect(() => {
        if (!provider) return;
        const { awareness } = provider;
        const nobody = read(new Map());
        let shown = JSON.stringify(nobody);
        const update = () => {
            const next = read(peerStates(awareness));
            const json = JSON.stringify(next);
            if (json === shown) return;
            shown = json;
            setValue(next);
        };
        update();
        awareness.on('change', update);
        return () => {
            awareness.off('change', update);
            setValue(nobody);
        };
    }, [provider, read]);

    return value;
}
