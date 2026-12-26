// Which tab a follower watches, read from what the open tabs of a document send. You follow a person, not a tab: of
// someone's tabs, the one whose view changed last counts, and a reload that gives a tab a new awareness id changes
// nothing. A person who follows someone themself is passed over for the one they follow. useFollow keeps one of these
// while it follows.

import { isRecord } from '@workspace/lib/guards';
import { readPerson } from './use-document-people';

type Tab<V> = {
    state: unknown;
    userId: string;
    following: string | null;
    view: V | null;
    // The two fields above as JSON, and the number of the change that last touched them.
    sent: string;
    change: number;
};

export class FollowedTabs<V> {
    private readonly tabs = new Map<number, Tab<V>>();
    private changes = 0;

    public constructor(private readonly parseView: (state: Record<string, unknown>) => V | null) {}

    // Takes the other tabs' states after a change. A state that didn't change is the same object, and a view that
    // didn't change stays the same one here.
    public read(peers: ReadonlyMap<number, unknown>): void {
        for (const id of this.tabs.keys()) if (!peers.has(id)) this.tabs.delete(id);
        for (const [id, state] of peers) {
            const known = this.tabs.get(id);
            const userId = readPerson(state)?.userId;
            if (known?.state === state || !isRecord(state) || userId === undefined) continue;
            const following = typeof state.following === 'string' ? state.following : null;
            const view = this.parseView(state);
            const sent = JSON.stringify([following, view]);
            if (known?.sent === sent) known.state = state;
            else this.tabs.set(id, { state, userId, following, view, sent, change: ++this.changes });
        }
    }

    // The tab at the end of the chain that starts with this person. Null when they show nothing, such as in a hidden
    // tab, and when the chain comes back to someone in it, since nobody leads then.
    public watched(personId: string, myId: string): { clientId: number; view: V | null } | null {
        const seen = new Set([myId]);
        let userId = personId;
        while (!seen.has(userId)) {
            seen.add(userId);
            const last = this.lastChanged(userId);
            if (!last) return null;
            const [clientId, { following, view }] = last;
            if (following === null) return { clientId, view };
            userId = following;
        }
        return null;
    }

    private lastChanged(userId: string): [number, Tab<V>] | undefined {
        return [...this.tabs]
            .filter(([, tab]) => tab.userId === userId && (tab.view !== null || tab.following !== null))
            .sort(([, a], [, b]) => b.change - a.change)[0];
    }
}
