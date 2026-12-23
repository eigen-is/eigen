// What the find bar asks of a Stickies board: the matches for a query, which cards and columns to outline, and a scroll
// to one match with a short flash. The board component calls it, hands the controller to the doc search provider and
// draws the highlighted ids itself.

import { buildSearchRegex } from '@workspace/lib/doc-search';
import type { CommentCard } from '@workspace/lib/types/comments';
import type { DocSearchController } from '@workspace/lib/types/doc-search';
import type { BoardData } from '@workspace/lib/types/stickies';
import type { RefObject } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { searchBoard } from '../search-board';

type StickiesDocSearchArgs = {
    board: BoardData;
    cards: Record<string, CommentCard>;
    // The board's filter hides cards, and a hidden one can't be scrolled to, so only the visible ones are searched.
    isCardVisible: (card: CommentCard) => boolean;
    boardScrollRef: RefObject<HTMLDivElement | null>;
};

export function useStickiesDocSearch({ board, cards, isCardVisible, boardScrollRef }: StickiesDocSearchArgs): {
    controller: DocSearchController;
    highlightedCardIds: ReadonlySet<string>;
    highlightedColumnIds: ReadonlySet<string>;
} {
    const [highlightedCardIds, setHighlightedCardIds] = useState<ReadonlySet<string>>(new Set());
    const [highlightedColumnIds, setHighlightedColumnIds] = useState<ReadonlySet<string>>(new Set());

    // The highlight's render rewrites the card's className, which would strip a flash class added before it, so reveal
    // records its target and the effect flashes it. The nonce makes a second reveal of one card flash again.
    const revealNonce = useRef(0);
    const [revealTarget, setRevealTarget] = useState<{ id: string; nonce: number } | null>(null);

    // The find bar searches again whenever the controller is a new object.
    const controller = useMemo<DocSearchController>(() => {
        const visibleCards = Object.fromEntries(Object.entries(cards).filter(([, c]) => isCardVisible(c)));
        return {
            search: (query, opts) => {
                const regex = buildSearchRegex(query, opts);
                return regex ? searchBoard(board, visibleCards, regex) : [];
            },
            highlightAll: (matches) => {
                const cardIds = new Set<string>();
                const columnIds = new Set<string>();
                for (const m of matches) {
                    if (m.id.startsWith('card:')) cardIds.add(m.id.slice(5));
                    else if (m.id.startsWith('column:')) columnIds.add(m.id.slice(7));
                }
                setHighlightedCardIds(cardIds);
                setHighlightedColumnIds(columnIds);
            },
            reveal: (matchId) => setRevealTarget({ id: matchId, nonce: ++revealNonce.current }),
        };
    }, [board, cards, isCardVisible]);

    useEffect(() => {
        if (!revealTarget) return;
        const el = boardScrollRef.current?.querySelector<HTMLElement>(`[data-search-anchor="${revealTarget.id}"]`);
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
        // Measuring between the two makes the browser start the animation again. The React Compiler drops a bare read of
        // a width, but keeps a call.
        el.classList.remove('eigen-search-flash');
        el.getBoundingClientRect();
        el.classList.add('eigen-search-flash');
        el.addEventListener('animationend', () => el.classList.remove('eigen-search-flash'), { once: true });
    }, [revealTarget, boardScrollRef]);

    return { controller, highlightedCardIds, highlightedColumnIds };
}
