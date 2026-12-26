// What a host reads off its peers, such as the cursors a grid draws or the cards people are on, as a value that changes
// only when the answer does. A peer's mouse sends up to twenty messages a second, and most of them change nothing for
// the host, so a host whose render is heavy reads through this and useAwarenessPeers stays for a layer of its own.

import { useEffect, useState } from 'react';
import type { WebsocketProvider } from 'y-websocket';

// As y-protocols hands them out: a state is whatever that peer's client sent.
type PeerStates = ReturnType<WebsocketProvider['awareness']['getStates']>;

// `read` is a function that never changes, and it answers plain data, since two answers are compared as JSON.
export function useAwarenessValue<T>(provider: WebsocketProvider | null, read: (peers: PeerStates) => T): T {
    const [value, setValue] = useState<T>(() => read(new Map()));

    useEffect(() => {
        if (!provider) return;
        const { awareness } = provider;
        const nobody = read(new Map());
        let shown = JSON.stringify(nobody);
        const update = () => {
            const peers = new Map(awareness.getStates());
            peers.delete(awareness.clientID);
            const next = read(peers);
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
