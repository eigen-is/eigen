// The selection ring of one object with its resize and rotate grips, such as a picture on a slide or a chart on a
// sheet. It owns the look, the pointer from press to release, and Shift, Alt and Escape meanwhile. The host says where
// its units are on screen, draws each preview and stores the result once. It works on one box, so a host draws a plain
// ring around several objects itself.

import type { Box } from '@workspace/lib/vector';
import { normalizeAngle, resizeRotatedRect, snapAngle } from '@workspace/lib/vector';
import { cn } from '@workspace/ui/lib/utils';
import { RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

// By a handle's direction, one step per 45° of turn.
const RESIZE_CURSORS = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'] as const;

// The grips sit on the ring, which floats 4 px off the box, so each offset is half a grip plus that gap.
const RESIZE_HANDLES = [
    { mode: 'resize-nw', position: '-top-2.5 -left-2.5', cursorIndex: 3, side: false },
    { mode: 'resize-ne', position: '-top-2.5 -right-2.5', cursorIndex: 1, side: false },
    { mode: 'resize-sw', position: '-bottom-2.5 -left-2.5', cursorIndex: 1, side: false },
    { mode: 'resize-se', position: '-bottom-2.5 -right-2.5', cursorIndex: 3, side: false },
    { mode: 'resize-n', position: '-top-2.5 left-1/2 -translate-x-1/2', cursorIndex: 0, side: true },
    { mode: 'resize-s', position: '-bottom-2.5 left-1/2 -translate-x-1/2', cursorIndex: 0, side: true },
    { mode: 'resize-w', position: 'top-1/2 -left-2.5 -translate-y-1/2', cursorIndex: 2, side: true },
    { mode: 'resize-e', position: 'top-1/2 -right-2.5 -translate-y-1/2', cursorIndex: 2, side: true },
] as const;

// The same handles on the frame of a crop, on its own edge. A corner takes at most a third of a small frame, so the
// picture between them can still be dragged.
const CROP_HANDLES = {
    'resize-nw': '-top-px -left-px size-1/3 max-h-5 max-w-5 border-t-3 border-l-3',
    'resize-ne': '-top-px -right-px size-1/3 max-h-5 max-w-5 border-t-3 border-r-3',
    'resize-sw': '-bottom-px -left-px size-1/3 max-h-5 max-w-5 border-b-3 border-l-3',
    'resize-se': '-bottom-px -right-px size-1/3 max-h-5 max-w-5 border-r-3 border-b-3',
    'resize-n': '-top-px left-1/2 h-3 w-6 -translate-x-1/2 border-t-3',
    'resize-s': '-bottom-px left-1/2 h-3 w-6 -translate-x-1/2 border-b-3',
    'resize-w': 'top-1/2 -left-px h-6 w-3 -translate-y-1/2 border-l-3',
    'resize-e': 'top-1/2 -right-px h-6 w-3 -translate-y-1/2 border-r-3',
} as const;

// On a box smaller than this on screen the grips would cover it, so the four side grips hide.
const SIDE_GRIP_MIN_SCREEN_PX = 40;
const DEFAULT_MIN_SIZE = 1;

function cursorFor(cursorIndex: number, angle: number): string {
    const step = (((Math.round(angle / 45) % 4) + 4) % 4) + cursorIndex;
    return RESIZE_CURSORS[step % 4];
}

const defaultFormatSize = (box: Box) => `${Math.round(box.width)} × ${Math.round(box.height)}`;

function sameBox(a: Box, b: Box): boolean {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.angle === b.angle;
}

export type ObjectTransformProps = {
    // In scene units and degrees.
    box: Box;
    // The ring's place and size in CSS. The turn is added here.
    boxToStyle: (box: Box) => React.CSSProperties;
    // It must scale both ways alike, or a turn on screen isn't the same turn in the scene.
    screenDeltaToScene: (dxPx: number, dyPx: number) => { dx: number; dy: number };
    showRotate: boolean;
    // 'aspect' always keeps the ratio and has corner grips only. 'aspect-default' keeps it at a corner unless Shift is
    // held, and 'free' only while Shift is held.
    resizeMode?: 'free' | 'aspect' | 'aspect-default';
    // 'crop' draws the frame of a picture being cropped: black handles on its edge instead of the ring and its grips.
    look?: 'object' | 'crop';
    // In scene units.
    minSize?: number;
    // Snaps a resized box, such as to the canvas's guides. It is skipped while the ratio is kept or Alt resizes from
    // the center, which a snap would break.
    snapBox?: (b: Box) => Box;
    // The text shown during a resize. Null shows none.
    formatSize?: ((box: Box) => string) | null;
    // A preview, never a write, which the host hands back as `box`. The first comes at the press, so a host can hold
    // its viewport still from there: a pan or a zoom during the drag would put the box in the wrong place.
    onTransform: (next: Box) => void;
    // Once per gesture that changed the box. `start` is the box at the press, so the host can write only the fields
    // that changed and a peer's edit of the others stays.
    onCommit: (next: Box, start: Box) => void;
    // Once per gesture, however it ends, an unmount among them. A host clears its preview here.
    onGestureEnd?: () => void;
};

export function ObjectTransform({
    box,
    boxToStyle,
    screenDeltaToScene,
    showRotate,
    resizeMode = 'free',
    look = 'object',
    minSize = DEFAULT_MIN_SIZE,
    snapBox,
    formatSize = defaultFormatSize,
    onTransform,
    onCommit,
    onGestureEnd,
}: ObjectTransformProps) {
    const [rotating, setRotating] = useState(false);
    // The side grips stay during a drag, or a box made small would take away the one that holds the pointer.
    const [dragging, setDragging] = useState(false);
    const ringRef = useRef<HTMLDivElement>(null);
    // The listeners are the document's, so an unmount during a drag, such as on a peer's delete, has to remove them.
    const dragAbort = useRef<AbortController | null>(null);
    const gestureEnd = useRef(onGestureEnd);
    gestureEnd.current = onGestureEnd;
    useEffect(
        () => () => {
            if (!dragAbort.current || dragAbort.current.signal.aborted) return;
            dragAbort.current.abort();
            gestureEnd.current?.();
        },
        [],
    );

    const startResize = (e: React.PointerEvent, mode: string) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        // A second finger on another grip starts nothing.
        if (dragAbort.current && !dragAbort.current.signal.aborted) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const controller = new AbortController();
        dragAbort.current = controller;
        const { signal } = controller;
        setDragging(true);
        const pointerId = e.pointerId;
        const snapshot = box;
        const startX = e.clientX;
        const startY = e.clientY;
        const cursor = { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey, shiftKey: e.shiftKey };
        const dir = mode.slice('resize-'.length);
        let latest: Box | null = null;

        const update = () => {
            const { dx, dy } = screenDeltaToScene(cursor.clientX - startX, cursor.clientY - startY);
            const keepAspect =
                resizeMode === 'aspect' || (resizeMode === 'aspect-default' ? !cursor.shiftKey : cursor.shiftKey);
            let next = resizeRotatedRect(mode, dx, dy, snapshot, { fromCenter: cursor.altKey, keepAspect }, minSize);
            if (snapBox && !cursor.altKey && !keepAspect) {
                const snapped = snapBox(next);
                const width = Math.max(minSize, snapped.width);
                const height = Math.max(minSize, snapped.height);
                // A side held to the smallest size grows back at the dragged edge, so the opposite one holds still.
                const x = dir.includes('w') ? snapped.x + snapped.width - width : snapped.x;
                const y = dir.includes('n') ? snapped.y + snapped.height - height : snapped.y;
                next = { x, y, width, height, angle: snapped.angle };
            }
            latest = next;
            onTransform(next);
        };

        const onMove = (me: PointerEvent) => {
            if (me.pointerId !== pointerId) return;
            cursor.clientX = me.clientX;
            cursor.clientY = me.clientY;
            cursor.altKey = me.altKey;
            cursor.shiftKey = me.shiftKey;
            update();
        };
        // In the capture phase, so the host's own Escape doesn't also deselect the object.
        const onKey = (ke: KeyboardEvent) => {
            if (ke.key === 'Escape') {
                ke.preventDefault();
                ke.stopPropagation();
                return cancel();
            }
            if (ke.key !== 'Alt' && ke.key !== 'Shift') return;
            cursor.altKey = ke.altKey;
            cursor.shiftKey = ke.shiftKey;
            update();
        };
        const teardown = () => {
            setDragging(false);
            controller.abort();
        };
        const commit = () => {
            teardown();
            if (latest && !sameBox(latest, snapshot)) {
                onCommit({ ...latest, angle: normalizeAngle(latest.angle) }, snapshot);
            }
            onGestureEnd?.();
        };
        const cancel = () => {
            teardown();
            onTransform(snapshot);
            onGestureEnd?.();
        };
        const onEnd = (pe: PointerEvent) => {
            if (pe.pointerId === pointerId) commit();
        };

        document.addEventListener('pointermove', onMove, { signal });
        document.addEventListener('pointerup', onEnd, { signal });
        document.addEventListener('pointercancel', onEnd, { signal });
        document.addEventListener('keydown', onKey, { signal, capture: true });
        document.addEventListener('keyup', onKey, { signal });
        // Browsers can drop the pointerup of a window that loses the focus, such as on Alt+Tab.
        window.addEventListener('blur', commit, { signal });
        onTransform(snapshot);
    };

    const startRotate = (e: React.PointerEvent) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        if (dragAbort.current && !dragAbort.current.signal.aborted) return;
        const ring = ringRef.current;
        if (!ring) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const controller = new AbortController();
        dragAbort.current = controller;
        const { signal } = controller;
        // A turn keeps the center, so the middle of the ring on screen is the pivot.
        const rect = ring.getBoundingClientRect();
        const pivotX = rect.left + rect.width / 2;
        const pivotY = rect.top + rect.height / 2;
        const pointerId = e.pointerId;
        const snapshot = box;
        const startAngle = Math.atan2(e.clientY - pivotY, e.clientX - pivotX);
        const cursor = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
        let latest: Box | null = null;
        setRotating(true);
        setDragging(true);

        const update = () => {
            const angleRad = Math.atan2(cursor.clientY - pivotY, cursor.clientX - pivotX);
            const deltaDeg = ((angleRad - startAngle) * 180) / Math.PI;
            let angle = snapshot.angle + deltaDeg;
            if (cursor.shiftKey) angle = snapAngle(angle);
            const next = { ...snapshot, angle };
            latest = next;
            onTransform(next);
        };

        const onMove = (me: PointerEvent) => {
            if (me.pointerId !== pointerId) return;
            cursor.clientX = me.clientX;
            cursor.clientY = me.clientY;
            cursor.shiftKey = me.shiftKey;
            update();
        };
        const onKey = (ke: KeyboardEvent) => {
            if (ke.key === 'Escape') {
                ke.preventDefault();
                ke.stopPropagation();
                return cancel();
            }
            if (ke.key !== 'Shift') return;
            cursor.shiftKey = ke.shiftKey;
            update();
        };
        const teardown = () => {
            setRotating(false);
            setDragging(false);
            controller.abort();
        };
        const commit = () => {
            teardown();
            if (latest && !sameBox(latest, snapshot)) {
                onCommit({ ...latest, angle: normalizeAngle(latest.angle) }, snapshot);
            }
            onGestureEnd?.();
        };
        const cancel = () => {
            teardown();
            onTransform(snapshot);
            onGestureEnd?.();
        };
        const onEnd = (pe: PointerEvent) => {
            if (pe.pointerId === pointerId) commit();
        };

        document.addEventListener('pointermove', onMove, { signal });
        document.addEventListener('pointerup', onEnd, { signal });
        document.addEventListener('pointercancel', onEnd, { signal });
        document.addEventListener('keydown', onKey, { signal, capture: true });
        document.addEventListener('keyup', onKey, { signal });
        window.addEventListener('blur', commit, { signal });
        onTransform(snapshot);
    };

    // The scene units one pixel on screen stands for.
    const perPx = screenDeltaToScene(1, 1);
    const screenW = perPx.dx !== 0 ? box.width / perPx.dx : Number.POSITIVE_INFINITY;
    const screenH = perPx.dy !== 0 ? box.height / perPx.dy : Number.POSITIVE_INFINITY;
    const showSides = dragging || (screenW >= SIDE_GRIP_MIN_SCREEN_PX && screenH >= SIDE_GRIP_MIN_SCREEN_PX);

    return (
        <div
            ref={ringRef}
            className={cn(
                'absolute pointer-events-none',
                look === 'crop' ? 'eigen-crop-frame' : 'eigen-selection-ring',
            )}
            style={{
                ...boxToStyle(box),
                transform: box.angle ? `rotate(${box.angle}deg)` : undefined,
                transformOrigin: 'center center',
            }}
        >
            {RESIZE_HANDLES.map(({ mode, position, cursorIndex, side }) =>
                side && (resizeMode === 'aspect' || !showSides) ? null : (
                    <div
                        key={mode}
                        className={cn(
                            'pointer-events-auto touch-none',
                            look === 'crop'
                                ? cn('eigen-crop-handle', CROP_HANDLES[mode])
                                : cn('eigen-selection-handle', position),
                        )}
                        style={{ cursor: cursorFor(cursorIndex, box.angle) }}
                        onPointerDown={(e) => startResize(e, mode)}
                    />
                ),
            )}
            {showRotate && (
                <>
                    <div className="absolute left-1/2 -translate-x-1/2 -top-7 h-6 w-px bg-selection-handle pointer-events-none" />
                    <div
                        className="absolute left-1/2 -translate-x-1/2 -top-10 flex h-4 w-4 items-center justify-center rounded-full bg-background border border-selection-handle pointer-events-auto cursor-grab touch-none"
                        onPointerDown={startRotate}
                    >
                        <RotateCw className="h-2.5 w-2.5 text-selection-handle" />
                    </div>
                </>
            )}
            {rotating && (
                // Turned back, so the text stays upright.
                <div
                    className="absolute left-1/2 -top-16 pointer-events-none whitespace-nowrap rounded bg-foreground px-1.5 py-0.5 text-xs text-background"
                    style={{ transform: `translateX(-50%) rotate(${-box.angle}deg)` }}
                >
                    {Math.round(normalizeAngle(box.angle))}°
                </div>
            )}
            {dragging && !rotating && formatSize && (
                <div
                    className="absolute left-1/2 top-full mt-2 pointer-events-none whitespace-nowrap rounded bg-foreground px-1.5 py-0.5 text-xs text-background"
                    style={{ transform: `translateX(-50%) rotate(${-box.angle}deg)` }}
                >
                    {formatSize(box)}
                </div>
            )}
        </div>
    );
}
