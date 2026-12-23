// The pointer-drag lifecycle for placing and resizing on a surface, such as a canvas handle's dot. One gesture at a time
// under pointer capture, a travel threshold before the first move counts, and every document listener torn down by one
// AbortController. A release and a window that loses the focus end the gesture, Escape and a cancelled pointer cancel it,
// and an unmount only tears it down. The caller keeps its own move, end and cancel bodies. It filters pointer types and
// buttons itself, since the hook prevents and stops the press at once.

import { DRAG_THRESHOLD_PX } from '@workspace/lib/constants/drag';
import type { MutableRefObject } from 'react';
import { useEffect, useRef } from 'react';

type PointerDragOptions = {
    // Client px the pointer travels before the drag goes live; below it the press is a click.
    threshold?: number;
    move: (e: PointerEvent) => void;
    // A press that never travelled is a click, which must not write; the caller's own draft says whether it moved.
    end: () => void;
    cancel: () => void;
};

type StartPointerDrag = (e: React.PointerEvent, options: PointerDragOptions) => void;

// `draggingRef` reads true from the press to its release, such as for a canvas that must not hit-test meanwhile.
export function usePointerDrag(draggingRef?: MutableRefObject<boolean>): StartPointerDrag {
    const abortRef = useRef<AbortController | null>(null);
    useEffect(() => () => abortRef.current?.abort(), []);

    return (e, { threshold = DRAG_THRESHOLD_PX, move, end, cancel }) => {
        e.preventDefault();
        // Claim the press before the surface's own handler, so the thing under the target isn't dragged instead.
        e.stopPropagation();
        if (abortRef.current && !abortRef.current.signal.aborted) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        if (draggingRef) draggingRef.current = true;
        const controller = new AbortController();
        abortRef.current = controller;
        const { signal } = controller;
        const pointerId = e.pointerId;
        const startX = e.clientX;
        const startY = e.clientY;
        let travelled = false;

        const release = () => {
            if (draggingRef) draggingRef.current = false;
            controller.abort();
        };
        const onMove = (me: PointerEvent) => {
            if (me.pointerId !== pointerId) return;
            if (!travelled) {
                if (Math.hypot(me.clientX - startX, me.clientY - startY) < threshold) return;
                travelled = true;
            }
            move(me);
        };
        const finish = () => {
            release();
            end();
        };
        const abandon = () => {
            release();
            cancel();
        };
        const onUp = (pe: PointerEvent) => {
            if (pe.pointerId === pointerId) finish();
        };
        const onCancel = (pe: PointerEvent) => {
            if (pe.pointerId === pointerId) abandon();
        };
        const onKey = (ke: KeyboardEvent) => {
            if (ke.key !== 'Escape') return;
            ke.preventDefault();
            ke.stopPropagation();
            abandon();
        };
        document.addEventListener('pointermove', onMove, { signal });
        document.addEventListener('pointerup', onUp, { signal });
        document.addEventListener('pointercancel', onCancel, { signal });
        document.addEventListener('keydown', onKey, { signal, capture: true });
        // Browsers can drop the pointerup of a window that loses the focus, such as on Alt+Tab.
        window.addEventListener('blur', finish, { signal });
    };
}
