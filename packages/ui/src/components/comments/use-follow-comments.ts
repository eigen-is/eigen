// The comments of the person you follow open and close on your screen too: the thread they read, or the list. While
// someone follows this tab it says what it shows, in its presence state, and while this tab follows it passes on what
// the other tab shows. Every host of comments calls it, such as the comments column and a board, and moves its own URL.

import { isRecord } from '@workspace/lib/guards';
import { useCallback, useEffect, useEffectEvent, useRef } from 'react';
import type { WebsocketProvider } from 'y-websocket';
import type { Follow } from '../collab';
import { useAwarenessValue } from '../collab';

// The open thread by its chat's name, or without one the list of comments.
export type OpenComments = { chat?: string };

// Null while they show no comments, and undefined while their tab doesn't say, such as one that is gone for a moment.
function readOpenComments(state: unknown): OpenComments | null | undefined {
    if (!isRecord(state)) return undefined;
    const { comments } = state;
    if (!isRecord(comments)) return comments === null ? null : undefined;
    return typeof comments.chat === 'string' ? { chat: comments.chat } : {};
}

export function useFollowComments({
    provider,
    follow: { follows, watchedId, publishes },
    open,
    show,
}: {
    provider: WebsocketProvider | null;
    follow: Follow;
    open: OpenComments | null;
    show: (theirs: OpenComments | null) => void;
}): void {
    const isOpen = open !== null;
    const chat = open?.chat;
    useEffect(() => {
        if (publishes) provider?.awareness.setLocalStateField('comments', isOpen ? { chat } : null);
    }, [provider, publishes, isOpen, chat]);
    // On its own, or a switch to another thread would say something else in between. Undefined, since a null left behind
    // would close the comments of whoever follows next, just before the open one arrives.
    useEffect(() => {
        if (!provider || !publishes) return;
        return () => provider.awareness.setLocalStateField('comments', undefined);
    }, [provider, publishes]);

    const readTheirs = useCallback(
        (peers: ReadonlyMap<number, unknown>) =>
            readOpenComments(watchedId === null ? undefined : peers.get(watchedId)),
        [watchedId],
    );
    const theirs = useAwarenessValue(provider, readTheirs);
    const lastRef = useRef<OpenComments | null>(null);
    const showTheirs = useEffectEvent(show);
    // Only a change of theirs counts, so what you had open stays while they open nothing, and what you close stays closed.
    useEffect(() => {
        if (!follows) lastRef.current = null;
        if (!follows || theirs === undefined) return;
        const last = lastRef.current;
        lastRef.current = theirs;
        if (!theirs !== !last || theirs?.chat !== last?.chat) showTheirs(theirs);
    }, [follows, theirs]);
}
