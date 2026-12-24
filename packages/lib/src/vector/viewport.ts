// The viewport of the shared canvas as pure math: the fit and the clamp of a bounded one, such as a slide, which opens
// fitted and which no pan may push off the screen, the fit of another person's view while you follow them, and the CSS
// and SVG transforms that place its layers. The infinite canvas scrolls forever and opens at its origin. Scroll is in
// scene units, and a scene point is at (scene + scroll) * zoom px, everywhere on the canvas.

import type { Box } from './geometry';
import { clamp } from './outline';

export type CanvasViewport = { zoom: number; scrollX: number; scrollY: number };
export type Extent = { width: number; height: number };

// The zooms a user can reach on the infinite canvas.
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 30;

// Screen px of breathing room around a fitted frame.
const FRAME_FIT_PADDING = 24;

// The page's border and rounding in screen px. The chrome layer draws them, since a border in the scaled scene layer
// is floored to whole px and turns blurry. The clip of what overhangs the page does scale, by `frameClipRadius`.
export const FRAME_CARD_BORDER = 1;
export const FRAME_CARD_RADIUS = 8;

export function frameClipRadius(zoom: number): number {
    return FRAME_CARD_RADIUS / zoom;
}

// Centers `extent` in `visible` scene units, or keeps the pan inside its edges when it is the larger of the two.
function clampAxis(scroll: number, visible: number, extent: number): number {
    if (visible >= extent) return (visible - extent) / 2;
    return Math.min(0, Math.max(visible - extent, scroll));
}

export function clampFrameViewport(v: CanvasViewport, container: Extent, frame: Extent): CanvasViewport {
    return {
        zoom: v.zoom,
        scrollX: clampAxis(v.scrollX, container.width / v.zoom, frame.width),
        scrollY: clampAxis(v.scrollY, container.height / v.zoom, frame.height),
    };
}

// The largest zoom that shows the whole frame with padding, centered. A container that isn't measured yet still gives
// a positive zoom, so nothing divides by zero after it.
export function fitFrameViewport(container: Extent, frame: Extent, padding = FRAME_FIT_PADDING): CanvasViewport {
    const width = Math.max(1, container.width - padding * 2);
    const height = Math.max(1, container.height - padding * 2);
    const zoom = Math.min(width / frame.width, height / frame.height);
    return clampFrameViewport({ zoom, scrollX: 0, scrollY: 0 }, container, frame);
}

// Shows a whole box, such as what the person you follow sees, centered and never zoomed in more than `zoom`, theirs.
export function fitBoxViewport(container: Extent, box: Omit<Box, 'angle'>, zoom: number): CanvasViewport {
    const fit = clamp(Math.min(zoom, container.width / box.width, container.height / box.height), MIN_ZOOM, MAX_ZOOM);
    return {
        zoom: fit,
        scrollX: container.width / 2 / fit - (box.x + box.width / 2),
        scrollY: container.height / 2 / fit - (box.y + box.height / 2),
    };
}

// The scene layer's CSS transform and the overlay group's SVG transform, one mapping in two syntaxes. Both callers
// apply it with transform-origin 0 0.
export function sceneTransform(v: CanvasViewport): string {
    return `translate(${v.scrollX * v.zoom}px, ${v.scrollY * v.zoom}px) scale(${v.zoom})`;
}

export function groupTransform(v: CanvasViewport): string {
    return `translate(${v.scrollX * v.zoom} ${v.scrollY * v.zoom}) scale(${v.zoom})`;
}

// Chrome in screen px, such as a selection ring, is laid out at the viewport React last rendered, and a live gesture
// runs ahead of that. This carries the layout onto `live`: places land exactly, and a detail with a size in px, such
// as a grip, scales until the gesture ends.
export function chromeTransform(rendered: CanvasViewport, live: CanvasViewport): string {
    if (live.zoom === rendered.zoom && live.scrollX === rendered.scrollX && live.scrollY === rendered.scrollY)
        return '';
    const scale = live.zoom / rendered.zoom;
    const dx = (live.scrollX - rendered.scrollX) * live.zoom;
    const dy = (live.scrollY - rendered.scrollY) * live.zoom;
    return `translate(${dx}px, ${dy}px) scale(${scale})`;
}
