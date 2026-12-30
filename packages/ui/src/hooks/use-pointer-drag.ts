// The pointer-drag lifecycle for placing and resizing on a surface, such as a canvas handle's dot: one gesture at a time
// under pointer capture. A release lands it, as does a window that loses the focus once it moved; Escape, a cancelled
// pointer and an unmount drop it. Alt or Shift, pressed or let go while the pointer rests, moves again at the same
// place, since they reshape a resize. The press is prevented and goes on up the page, so an open menu closes on it, and
// a surface around the target leaves a prevented press alone.

import { DRAG_THRESHOLD_PX } from '@workspace/lib/constants/drag';
import type { MutableRefObject } from 'react';
import { useEffect, useRef } from 'react';

// Where the pointer is, and the modifier keys held there.
export type DragPoint = Pick<PointerEvent, 'clientX' | 'clientY' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>;

type PointerDragOptions = {
    // Client px the pointer travels before the drag goes live; below it the press is a click. A handle passes 0. The
    // travel still counts from the press, so a drag can go out and come back to land a pixel away.
    threshold?: number;
    move: (at: DragPoint) => void;
    // Once per gesture. One that landed without travelling is a click, which must not write; the caller's own draft says
    // whether it moved.
    end: (landed: boolean) => void;
};

// Whether the press started a drag, which another button or a second finger doesn't.
type StartPointerDrag = (e: React.PointerEvent, options: PointerDragOptions) => boolean;

// `draggingRef` reads true from the press to its release, such as for a canvas that must not hit-test meanwhile.
export function usePointerDrag(draggingRef?: MutableRefObject<boolean>): StartPointerDrag {
    const cancelRef = useRef<(() => void) | null>(null);
    useEffect(() => () => cancelRef.current?.(), []);

    return (e, { threshold = DRAG_THRESHOLD_PX, move, end }) => {
        if (e.button !== 0) return false;
        e.preventDefault();
        if (cancelRef.current) return false;
        e.currentTarget.setPointerCapture(e.pointerId);
        if (draggingRef) draggingRef.current = true;
        const { pointerId, clientX, clientY } = e;
        const controller = new AbortController();
        const { signal } = controller;
        // Null until the pointer has travelled.
        let last: DragPoint | null = null;

        const finish = (landed: boolean) => {
            controller.abort();
            cancelRef.current = null;
            if (draggingRef) draggingRef.current = false;
            end(landed);
        };
        cancelRef.current = () => finish(false);
        const onMove = (me: PointerEvent) => {
            if (me.pointerId !== pointerId) return;
            if (!last && Math.hypot(me.clientX - clientX, me.clientY - clientY) < threshold) return;
            last = me;
            move(me);
        };
        const onUp = (pe: PointerEvent) => {
            if (pe.pointerId === pointerId) finish(true);
        };
        const onCancel = (pe: PointerEvent) => {
            if (pe.pointerId === pointerId) finish(false);
        };
        const onKey = (ke: KeyboardEvent) => {
            if (ke.key === 'Escape') {
                // An Escape held since before the press is let go here too.
                if (ke.type === 'keyup') return;
                ke.preventDefault();
                ke.stopPropagation();
                finish(false);
            } else if (last && (ke.key === 'Alt' || ke.key === 'Shift')) {
                const { altKey, shiftKey, ctrlKey, metaKey } = ke;
                move({ clientX: last.clientX, clientY: last.clientY, altKey, shiftKey, ctrlKey, metaKey });
            }
        };
        document.addEventListener('pointermove', onMove, { signal });
        document.addEventListener('pointerup', onUp, { signal });
        document.addEventListener('pointercancel', onCancel, { signal });
        document.addEventListener('keydown', onKey, { signal, capture: true });
        document.addEventListener('keyup', onKey, { signal, capture: true });
        // Browsers can drop the pointerup of a window that loses the focus, such as on Alt+Tab. A click needs that release.
        window.addEventListener('blur', () => finish(last !== null), { signal });
        return true;
    };
}
