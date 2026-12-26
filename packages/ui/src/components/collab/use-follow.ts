// Follow someone in a document: your view goes where theirs goes until you scroll, click or type yourself. An editor
// calls useFollow once with its provider and a FollowView, the only part that knows its scrollers. The hook tells the
// top bar who is in the document, tells the others whom this tab follows, sends this tab's view while someone follows
// its user, and moves this screen while it follows. All of it travels on the live presence states and none is stored.

import { useAuth } from '@workspace/lib/auth';
import { isRecord } from '@workspace/lib/guards';
import { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { WebsocketProvider } from 'y-websocket';
import { prefersReducedMotion } from '../../hooks/prefers-reduced-motion';
import { useLayout } from '../layout/app/layout-context';
import type { FollowView, LastMoved } from './follow-view';
import { ViewMover } from './follow-view';
import { FollowedTabs } from './followed-tabs';
import { onOwnInput } from './own-input';
import { useAwarenessValue } from './use-awareness-value';
import type { DocumentPerson } from './use-document-people';
import { useDocumentPeople } from './use-document-people';

// What the pictures in the top bar and the bar over the document show and do.
export type DocumentPeople = {
    people: readonly DocumentPerson[];
    followed: DocumentPerson | null;
    // The person you follow is gone for a moment, such as while they reload the page.
    waiting: boolean;
    follow: (person: DocumentPerson | null) => void;
};

// What an editor draws the followed person's mouse with, and sends its own by.
export type Follow = {
    // From the click until it ends, also while it waits for the person.
    follows: boolean;
    // The awareness id of the tab this one follows, at the end of a chain.
    watchedId: number | null;
    // While others follow this tab, which then sends its view and its mouse. A tab that follows someone sends neither.
    publishes: boolean;
    // Calls back in each frame while this tab follows, after the view moved, until the returned function is called.
    onFrame: (step: (dtMs: number) => void) => () => void;
};

export const FOLLOW_SEND_MS = 100;
const WAIT_MS = 30_000;

export function useFollow<V>(provider: WebsocketProvider | null, view: FollowView<V>): Follow {
    const { user } = useAuth();
    const { setDocumentPeople } = useLayout();
    const myId = user?.id;
    const people = useDocumentPeople(provider);
    const [followed, setFollowed] = useState<DocumentPerson | null>(null);
    const [watchedId, setWatchedId] = useState<number | null>(null);
    const followedId = followed?.userId;
    const waiting = followed !== null && !people.some(({ userId }) => userId === followedId);

    const readFollowed = useCallback(
        (peers: ReadonlyMap<number, unknown>) =>
            [...peers.values()].some((state) => isRecord(state) && myId !== undefined && state.following === myId),
        [myId],
    );
    const isFollowed = useAwarenessValue(provider, readFollowed);
    const publishes = isFollowed && followed === null;

    useEffect(() => {
        setDocumentPeople({ people, followed, waiting, follow: setFollowed });
        return () => setDocumentPeople(null);
    }, [people, followed, waiting, setDocumentPeople]);

    useEffect(() => {
        if (!provider || !followedId) return;
        provider.awareness.setLocalStateField('following', followedId);
        return () => provider.awareness.setLocalStateField('following', null);
    }, [provider, followedId]);

    useEffect(() => {
        if (!waiting) return;
        const timer = setTimeout(() => setFollowed(null), WAIT_MS);
        return () => clearTimeout(timer);
    }, [waiting]);

    // The view of the latest render, for the timer and the frames below.
    const viewNow = useEffectEvent(() => view);

    // Reading ten times a second also catches a resize, a panel that opens and another sheet, with no event for any.
    useEffect(() => {
        if (!provider || !publishes) return;
        const { awareness } = provider;
        const nothing = JSON.stringify(null);
        let sent = nothing;
        let cursor: string | undefined;
        // Since the cursor last changed. The mouse a tab sends also changes when typing scrolls the page under it.
        let handMoved = false;
        const onHand = () => {
            handMoved = true;
        };
        const publish = () => {
            const { cursorField, read } = viewNow();
            const state = awareness.getLocalState() ?? {};
            // An editor sends the same caret again when someone else types.
            const nextCursor = JSON.stringify(cursorField && state[cursorField]);
            if (nextCursor !== cursor) handMoved = false;
            cursor = nextCursor;
            const moved: LastMoved = handMoved && state.mouse ? 'mouse' : 'cursor';
            const next = document.hidden ? null : read(moved);
            const json = JSON.stringify(next);
            if (json === sent) return;
            sent = json;
            awareness.setLocalStateField('view', next);
        };
        publish();
        const timer = setInterval(publish, FOLLOW_SEND_MS);
        document.addEventListener('visibilitychange', publish);
        window.addEventListener('pointermove', onHand, true);
        window.addEventListener('wheel', onHand, { capture: true, passive: true });
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', publish);
            window.removeEventListener('pointermove', onHand, true);
            window.removeEventListener('wheel', onHand, true);
            if (sent !== nothing) awareness.setLocalStateField('view', null);
        };
    }, [provider, publishes]);

    const [frameSteps] = useState(() => new Set<(dtMs: number) => void>());
    const onFrame = useCallback(
        (step: (dtMs: number) => void) => {
            frameSteps.add(step);
            return () => void frameSteps.delete(step);
        },
        [frameSteps],
    );

    useEffect(() => {
        if (!provider || !followedId || !myId) return;
        const { awareness } = provider;
        const tabs = new FollowedTabs((state) => viewNow().parse(state));
        const mover = new ViewMover(viewNow);
        let watched = tabs.watched(followedId, myId);
        const read = () => {
            const peers = new Map(awareness.getStates());
            peers.delete(awareness.clientID);
            tabs.read(peers);
            watched = tabs.watched(followedId, myId);
            setWatchedId(watched?.clientId ?? null);
        };
        read();
        awareness.on('change', read);

        // React hears of it a moment later, and a frame in between would undo what the user just did.
        const stop = () => {
            cancelAnimationFrame(frame);
            setFollowed(null);
        };
        const stopListening = onOwnInput(stop);

        let last: number | undefined;
        const step = (now: number) => {
            frame = requestAnimationFrame(step);
            // A jump is the movement after an endless wait.
            const dtMs = prefersReducedMotion() ? Number.POSITIVE_INFINITY : now - (last ?? now);
            last = now;
            if (!mover.step(watched?.view ?? null, dtMs)) stop();
            for (const next of frameSteps) next(dtMs);
        };
        let frame = requestAnimationFrame(step);
        return () => {
            cancelAnimationFrame(frame);
            stopListening();
            awareness.off('change', read);
            setWatchedId(null);
        };
    }, [provider, followedId, myId, frameSteps]);

    const follows = followed !== null;
    return useMemo(() => ({ follows, watchedId, publishes, onFrame }), [follows, watchedId, publishes, onFrame]);
}
