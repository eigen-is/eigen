// Holds a hover card open while the pointer is on it or on its straight way there from its anchor, such as a comment's
// card beside a mark or a sheet's link card under its cell. A slow hand crosses the gap, or the next cell's own hover
// target, before it reaches the card, so the way holds the card as the card itself does. The host owns when the card
// shows: it hears enter on every holding move and leave once the pointer is off the way, and its own report of the
// anchor ends the hold. The anchor and the card are measured on each move, so a scroll or a zoom between moves counts.

import type { RefObject } from 'react';
import { useEffect } from 'react';

type Point = { x: number; y: number };
type Measurable = { getBoundingClientRect: () => DOMRect };

const PAGE_LISTENER = { capture: true, passive: true };

// A new anchor, or none, starts the way afresh.
export function useHoverCardHold(
    anchor: Measurable | null,
    card: RefObject<HTMLElement | null>,
    enterCard: () => void,
    leaveCard: () => void,
): void {
    useEffect(() => {
        if (!anchor) return;
        let lastOnAnchor: Point | null = null;
        let held = false;
        const onMove = (event: PointerEvent) => {
            const point = { x: event.clientX, y: event.clientY };
            // Back on the anchor the host's own report takes over, and a mark may send it before this move arrives.
            if (contains(anchor.getBoundingClientRect(), point)) {
                lastOnAnchor = point;
                held = false;
                return;
            }
            const box = card.current?.getBoundingClientRect();
            const holds =
                box !== undefined &&
                (contains(box, point) || (lastOnAnchor !== null && heading(lastOnAnchor, point, box)));
            // Every holding move says so, because the host's report of another of the card's cells ends the hold.
            if (holds) {
                held = true;
                enterCard();
                return;
            }
            lastOnAnchor = null;
            if (!held) return;
            held = false;
            leaveCard();
        };
        document.addEventListener('pointermove', onMove, PAGE_LISTENER);
        return () => document.removeEventListener('pointermove', onMove, PAGE_LISTENER);
    }, [anchor, card, enterCard, leaveCard]);
}

const contains = (rect: DOMRect, { x, y }: Point) =>
    x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

// Whether the line from `from` through `to` reaches the rect past `to`, so `to` lies between them.
function heading(from: Point, to: Point, rect: DOMRect): boolean {
    let enters = Number.NEGATIVE_INFINITY;
    let leaves = Number.POSITIVE_INFINITY;
    const axes: [number, number, number, number][] = [
        [from.x, to.x - from.x, rect.left, rect.right],
        [from.y, to.y - from.y, rect.top, rect.bottom],
    ];
    for (const [start, step, min, max] of axes) {
        if (step === 0) {
            if (start < min || start > max) return false;
            continue;
        }
        const [a, b] = [(min - start) / step, (max - start) / step];
        enters = Math.max(enters, Math.min(a, b));
        leaves = Math.min(leaves, Math.max(a, b));
    }
    return enters >= 1 && enters <= leaves;
}
