// On a phone each Stickies column fills the screen, and the board snaps to whole columns, so a drag reaches the next
// column by paging: a finger held at the board's left or right edge slides it one column that way, and one more for
// each further hold. dnd-kit's own edge scroll moves a few pixels at a time, which the column snap pulls back.

import type { RefObject } from 'react';
import { useEffect } from 'react';

// How long a finger waits at the edge before the board slides a column, and between slides while it stays.
export const EDGE_HOLD_MS = 500;
// The part of the board's width at each side where a held finger pages.
const EDGE_FRACTION = 0.15;

export function useEdgePaging(scrollerRef: RefObject<HTMLElement | null>, active: boolean): void {
    useEffect(() => {
        if (!active) return;
        let side: -1 | 0 | 1 = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;

        // A smooth scroll by one width lands on the next column, since a column with its margins is one board width.
        const page = () => {
            const scroller = scrollerRef.current;
            if (!scroller) return;
            scroller.scrollBy({ left: side * scroller.clientWidth, behavior: 'smooth' });
            timer = setTimeout(page, EDGE_HOLD_MS);
        };

        // Pointer events follow a finger as well as a mouse, and a dnd-kit drag stops the browser's own panning.
        const onPointerMove = (e: PointerEvent) => {
            const scroller = scrollerRef.current;
            if (!scroller) return;
            const rect = scroller.getBoundingClientRect();
            const edge = rect.width * EDGE_FRACTION;
            const next = e.clientX < rect.left + edge ? -1 : e.clientX > rect.right - edge ? 1 : 0;
            if (next === side) return;
            side = next;
            clearTimeout(timer);
            if (side) timer = setTimeout(page, EDGE_HOLD_MS);
        };

        window.addEventListener('pointermove', onPointerMove);
        return () => {
            window.removeEventListener('pointermove', onPointerMove);
            clearTimeout(timer);
        };
    }, [scrollerRef, active]);
}
