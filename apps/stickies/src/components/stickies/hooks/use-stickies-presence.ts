// Who is on which card of a Stickies board, through the board's Yjs awareness. useStickiesPresence publishes the
// user's name, color and the card they work on, such as the one whose dialog is open, but no card that Follow opened,
// since the person who is followed isn't told. useCardPresence turns the other peers' states into a map from card to
// peer, which the board draws as outlines. The board calls both.

import type { AuthUser } from '@workspace/lib/types/auth';
import type { CursorPeerState } from '@workspace/ui/components/collab';
import { useAwarenessIdentity, useAwarenessValue } from '@workspace/ui/components/collab';
import { useEffect, useMemo, useRef } from 'react';
import type { WebsocketProvider } from 'y-websocket';

type StickiesPeerState = CursorPeerState;

// A remote peer's presence on one card: the identity to tint its outline and label with.
export type CardPeer = { name: string; color: string };

// A read-only viewer publishes too, so others see them, as in Slides and Vector.
export function useStickiesPresence(
    provider: WebsocketProvider | null,
    user: AuthUser | null,
    selectedCardIds: string[],
    follows: boolean,
): void {
    useAwarenessIdentity(provider, user);

    useEffect(() => {
        if (!provider || follows) return;
        provider.awareness.setLocalStateField('selection', selectedCardIds);
    }, [provider, selectedCardIds, follows]);
}

// The map changes only when someone moves to another card, and a peer who stays keeps their object, so only the cards
// that changed render again.
export function useCardPresence(provider: WebsocketProvider | null): ReadonlyMap<string, CardPeer> {
    const peerCards = useAwarenessValue(provider, readPeerCards);
    const prevRef = useRef<ReadonlyMap<string, CardPeer>>(new Map());

    return useMemo(() => {
        const next = new Map<string, CardPeer>();
        for (const [cardId, peer] of peerCards) {
            const prev = prevRef.current.get(cardId);
            next.set(cardId, prev && prev.name === peer.name && prev.color === peer.color ? prev : peer);
        }
        prevRef.current = next;
        return next;
    }, [peerCards]);
}

function readPeerCards(peers: ReadonlyMap<number, StickiesPeerState>): [cardId: string, peer: CardPeer][] {
    return [...peers.values()].flatMap(({ user, selection }) =>
        user
            ? (selection ?? []).map((cardId): [string, CardPeer] => [cardId, { name: user.name, color: user.color }])
            : [],
    );
}
