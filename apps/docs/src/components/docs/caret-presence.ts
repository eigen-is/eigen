// The live connection as the caret plugin of each Docs editor sees it. That plugin draws everyone's caret again at each
// message about who is in the document, and one redraw goes through every block of a long document. The same messages
// carry where a followed person looks and points, up to thirty times a second, so they reach the plugin only when a
// caret, a name or a color changed.

import type { WebsocketProvider } from 'y-websocket';

type Awareness = WebsocketProvider['awareness'];
type Change = { added: readonly number[]; updated: readonly number[]; removed: readonly number[] };
type Listener = (change: Change, origin: unknown) => void;

// The part of the provider the caret extension uses.
export type CaretPresence = {
    awareness: Pick<Awareness, 'states' | 'getStates' | 'getLocalState' | 'setLocalStateField'> & {
        on: (event: string, listener: Listener) => void;
        off: (event: string, listener: Listener) => void;
    };
};

export function caretPresence({ awareness }: WebsocketProvider): CaretPresence {
    const heard = new Map<Listener, Listener>();
    return {
        awareness: {
            states: awareness.states,
            getStates: () => awareness.getStates(),
            getLocalState: () => awareness.getLocalState(),
            setLocalStateField: (field, value) => awareness.setLocalStateField(field, value),
            on: (event, listener) => {
                const carets = new Map<number, string>();
                const hear: Listener = (change, origin) => {
                    for (const id of change.removed) carets.delete(id);
                    let moved = change.removed.length > 0;
                    for (const id of [...change.added, ...change.updated]) {
                        const state = awareness.getStates().get(id);
                        const caret = JSON.stringify([state?.user, state?.cursor]);
                        if (carets.get(id) === caret) continue;
                        carets.set(id, caret);
                        moved = true;
                    }
                    if (moved) listener(change, origin);
                };
                heard.set(listener, hear);
                awareness.on(event, hear);
            },
            off: (event, listener) => {
                const hear = heard.get(listener);
                if (hear) awareness.off(event, hear);
                heard.delete(listener);
            },
        },
    };
}
