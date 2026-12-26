// What following someone means in a drawing: you see the whole part of it they see. That part is a box in the drawing's
// own coordinates with their zoom, and it fits any screen, zoomed in no more than they are. The vector editor hands
// this to useFollow.

import { isRecord, readNumberIn } from '@workspace/lib/guards';
import type { CanvasViewport } from '@workspace/lib/vector';
import { fitBoxViewport, MAX_ZOOM, MIN_ZOOM } from '@workspace/lib/vector';
import type { FollowView, Place } from '@workspace/ui/components/collab';
import type { CanvasHandle } from '@workspace/ui/components/vector';
import type { RefObject } from 'react';

type DrawingView = { x: number; y: number; width: number; height: number; zoom: number };

// The zoom and the drawing's place on the screen ease together, so the point under the mouse doesn't drift. A zoom of 1
// weighs as much as this many pixels, since it moves what is far from the corner that much further.
const ZOOM_PX = 100_000;
// Further than any drawing goes, for the numbers another client sends.
const FAR = 1e9;

const toPlace = ({ zoom, scrollX, scrollY }: CanvasViewport) => ({
    zoom: zoom * ZOOM_PX,
    x: scrollX * zoom,
    y: scrollY * zoom,
});

function toViewport({ zoom, x, y }: Place['at']): CanvasViewport {
    const scale = zoom / ZOOM_PX;
    return { zoom: scale, scrollX: x / scale, scrollY: y / scale };
}

export function drawingView(canvasRef: RefObject<CanvasHandle | null>): FollowView<DrawingView> {
    // Null while the canvas has no size, such as under a phone's column.
    const live = () => {
        const now = canvasRef.current?.liveViewport();
        return now && now.extent.width > 0 && now.extent.height > 0 ? now : null;
    };
    return {
        read: () => {
            const now = live();
            if (!now) return null;
            const { zoom, scrollX, scrollY } = now.viewport;
            const { width, height } = now.extent;
            return { x: -scrollX, y: -scrollY, width: width / zoom, height: height / zoom, zoom };
        },
        parse: ({ view }) => {
            if (!isRecord(view)) return null;
            const x = readNumberIn(view.x, -FAR, FAR);
            const y = readNumberIn(view.y, -FAR, FAR);
            const width = readNumberIn(view.width, 1, FAR);
            const height = readNumberIn(view.height, 1, FAR);
            const zoom = readNumberIn(view.zoom, MIN_ZOOM, MAX_ZOOM);
            const whole = x !== null && y !== null && width !== null && height !== null && zoom !== null;
            return whole ? { x, y, width, height, zoom } : null;
        },
        resolve: ({ zoom, ...box }) => {
            const now = live();
            return now && { at: toPlace(fitBoxViewport(now.extent, box, zoom)) };
        },
        current: () => {
            const now = live();
            return { at: now ? toPlace(now.viewport) : {} };
        },
        show: ({ at }) => {
            canvasRef.current?.showViewport(toViewport(at));
            return true;
        },
        // What is in the middle of the screen at the end, and how far from there it is now.
        distance: (from, to) => {
            const { width, height } = live()?.extent ?? { width: 0, height: 0 };
            const middle = (size: number, axis: 'x' | 'y') => {
                const point = (size / 2 - to[axis]) / to.zoom;
                return point * from.zoom + from[axis] - size / 2;
            };
            return Math.hypot(middle(width, 'x'), middle(height, 'y'));
        },
    };
}
