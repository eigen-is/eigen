// The pointer-drag lifecycle for placing and resizing on a surface, such as a canvas handle's dot. One gesture at a
// time under pointer capture, with the main button, and a travel threshold before the first move counts. A release and
// a window that loses the focus end the gesture; Escape, a cancelled pointer and an unmount cancel it, so each gesture
// ends once. The caller keeps its own move, end and cancel bodies. A press the hook takes is prevented and goes on up
// the page, so an open menu closes on it, and a surface around the target leaves a prevented press alone.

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
    const cancelRef = useRef<(() => void) | null>(null);
    useEffect(() => () => cancelRef.current?.(), []);

    return (e, { threshold = DRAG_THRESHOLD_PX, move, end, cancel }) => {
        if (e.button !== 0) return;
        e.preventDefault();
        if (cancelRef.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        if (draggingRef) draggingRef.current = true;
        const { pointerId, clientX, clientY } = e;
        const controller = new AbortController();
        const { signal } = controller;
        let travelled = false;

        const finish = (tell: () => void) => {
            controller.abort();
            cancelRef.current = null;
            if (draggingRef) draggingRef.current = false;
            tell();
        };
        const abandon = () => finish(cancel);
        cancelRef.current = abandon;
        const onMove = (me: PointerEvent) => {
            if (me.pointerId !== pointerId) return;
            if (!travelled && Math.hypot(me.clientX - clientX, me.clientY - clientY) < threshold) return;
            travelled = true;
            move(me);
        };
        const onUp = (pe: PointerEvent) => {
            if (pe.pointerId === pointerId) finish(end);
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
        window.addEventListener('blur', () => finish(end), { signal });
    };
}
