// The other people's live states on a collab document, such as their name, cursor and selection, for the editor that
// draws them. The hook listens to the provider's Yjs awareness, leaves out the tab's own state, and re-renders only when
// a peer's state changes or a peer comes or goes. y-protocols gives a client a new state object only when that client
// publishes, so a memoized view per peer can skip the rest.

import { useEffect, useState } from 'react';
import type { WebsocketProvider } from 'y-websocket';

// `S` is the state the host's app publishes. The server refuses a state with a wrong shape in a field it has a rule for,
// so a host checks only the other fields it reads, as the sheet grid does.
export function useAwarenessPeers<S>(provider: WebsocketProvider | null): Map<number, S> {
    const [peers, setPeers] = useState<Map<number, S>>(() => new Map());

    useEffect(() => {
        if (!provider) {
            setPeers((prev) => (prev.size === 0 ? prev : new Map()));
            return;
        }
        const { awareness } = provider;
        const selfId = awareness.clientID;
        const rebuild = (delta?: { added: number[]; updated: number[]; removed: number[] }) => {
            // The tab's own cursor moves about every 50 ms and changes no peer.
            if (
                delta &&
                delta.added.length === 0 &&
                delta.removed.length === 0 &&
                delta.updated.every((id) => id === selfId)
            ) {
                return;
            }
            setPeers((prev) => {
                const next = new Map<number, S>();
                for (const [clientId, state] of awareness.getStates()) {
                    if (clientId === selfId) continue;
                    next.set(clientId, state as S);
                }
                if (next.size === prev.size) {
                    let identical = true;
                    for (const [clientId, state] of next) {
                        if (prev.get(clientId) !== state) {
                            identical = false;
                            break;
                        }
                    }
                    if (identical) return prev;
                }
                return next;
            });
        };
        rebuild();
        awareness.on('change', rebuild);
        return () => awareness.off('change', rebuild);
    }, [provider]);

    return peers;
}
