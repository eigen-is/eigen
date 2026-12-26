// The live connection as the caret plugin of each Docs editor sees it. That plugin draws everyone's caret again at each
// message about who is in the document, and one redraw goes through every block of a long document. The same messages
// carry where a followed person looks and points, many times a second, so they reach the plugin only when a caret, a
// name or a color changed.

import type { WebsocketProvider } from 'y-websocket';

type Awareness = WebsocketProvider['awareness'];

// The part of the provider the caret extension uses.
export type CaretPresence = {
    awareness: Pick<Awareness, 'states' | 'getStates' | 'getLocalState' | 'setLocalStateField'> & {
        on: (event: string, listener: () => void) => void;
        off: (event: string, listener: () => void) => void;
    };
};

export function caretPresence({ awareness }: WebsocketProvider): CaretPresence {
    const heard = new Map<() => void, () => void>();
    return {
        awareness: {
            states: awareness.states,
            getStates: () => awareness.getStates(),
            getLocalState: () => awareness.getLocalState(),
            setLocalStateField: (field, value) => awareness.setLocalStateField(field, value),
            on: (event, listener) => {
                let drawn = '';
                const hear = () => {
                    const states = [...awareness.getStates()];
                    const carets = JSON.stringify(states.map(([id, { user, cursor }]) => [id, user, cursor]));
                    if (carets === drawn) return;
                    drawn = carets;
                    listener();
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
