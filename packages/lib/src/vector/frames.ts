// Frames: the bounded pages a canvas can hold. A deck is a canvas whose elements all carry a frameId;
// a drawing is the same canvas with no frames at all. Every frame of a deck has the size of the deck's page, and
// clips what overhangs it. The page has a size in pt, such as a poster's, and this is also where a deck's px become pt.

import { MAX_FONT_SIZE, MIN_FONT_SIZE, snapFontSize } from '../constants/fonts';
import { ptToPx, pxToPt } from '../docs/eigendoc/page';
import { serializeBackgroundFill } from './fill';
import type { Point } from './geometry';
import { round } from './points';
import type { SlidePage } from './types';
import type { Extent } from './viewport';

// Every frame is this wide whatever the deck's page, so a change of page moves nothing sideways, and the page's width
// in pt sets the deck's pt per px.
export const FRAME_WIDTH = 1920;

// The range of a page's side in pt, PowerPoint's 1 to 56 in.
export const MIN_SLIDE_SIDE = 72;
export const MAX_SLIDE_SIDE = 4032;

// 10 in, the deck whose font sizes reach the highest px.
export const TEN_INCH_SLIDE_WIDTH = 720;

export function slidePxToPt(px: number, slideWidth: number): number {
    return (px * slideWidth) / FRAME_WIDTH;
}

export function slidePtToPx(pt: number, slideWidth: number): number {
    return (pt * FRAME_WIDTH) / slideWidth;
}

// The size of every frame of a deck in px. Rounded, so a 16:9 page is exactly 1080 tall and a 4:3 one 1440.
export function slideExtent({ slideWidth, slideHeight }: SlidePage): Extent {
    return { width: FRAME_WIDTH, height: round(slidePtToPx(slideHeight, slideWidth)) };
}

// A canvas font size as the pt the shared clipboard's text carries (EigenClipboardTypography), and back: a deck's at
// its own width, a drawing's, which has none, at CSS's 96 dpi, the scale its PDF and SVG print at.
export function canvasPxToPt(px: number, slideWidth: number | undefined): number {
    return slideWidth === undefined ? pxToPt(px) : slidePxToPt(px, slideWidth);
}

export function canvasPtToPx(pt: number, slideWidth: number | undefined): number {
    return slideWidth === undefined ? ptToPx(pt) : slidePtToPx(pt, slideWidth);
}

// A stored px size as a deck shows it: pt on fonts.ts' half-point grid. Showing it writes nothing: the stored px
// changes only when the user sets a size, so a box pasted between a deck and a drawing keeps its size to the bit.
export function slideFontSize(px: number, slideWidth: number): number {
    return snapFontSize(slidePxToPt(px, slideWidth));
}

// A size an importer writes, on the half-point grid at the deck's scale, so a 44 pt title shows 44.
export function snapSlideFontSize(px: number, slideWidth: number): number {
    return slidePtToPx(slideFontSize(px, slideWidth), slideWidth);
}

// The px range a stored size may hold, for a deck and a drawing alike, so a paste between them keeps its px: fonts.ts'
// pt range on the widest deck and on a 10 in one.
export const MIN_FONT_SIZE_PX = slidePtToPx(MIN_FONT_SIZE, MAX_SLIDE_SIDE);
export const MAX_FONT_SIZE_PX = slidePtToPx(MAX_FONT_SIZE, TEN_INCH_SLIDE_WIDTH);

// `background` is a serialized BackgroundFill ('' = none), the same codec element fills use, so the
// reader has one validator and the panel one writer. `index` is a fractional index like an element's.
// `notes` is what the presenter says with the slide, rich text as a text box's `html`, '' for none.
export type VectorFrame = {
    id: string;
    index: string;
    name: string;
    width: number;
    height: number;
    background: string;
    notes: string;
};

// The stored keys a frame writer may set. The size is the deck's, never stored on a frame.
export const FRAME_FIELDS: readonly string[] = ['id', 'index', 'name', 'background', 'notes'];

// White, not '': a frame without a background is invisible on the present-mode backdrop and exports as a hole.
export const DEFAULT_FRAME_BACKGROUND: string = serializeBackgroundFill({ type: 'solid', color: '#ffffff' });

// Whether a scene point is ON the page. A frame clips its overhang, so a creation gesture that starts
// off the page would write an element (and mount an in-place editor) nobody can see.
export function pointInFrame(p: Point, frame: VectorFrame): boolean {
    return p.x >= 0 && p.y >= 0 && p.x <= frame.width && p.y <= frame.height;
}

// The elements homed to one frame. '' selects the infinite canvas's own elements.
export function elementsInFrame<T extends { frameId: string }>(elements: readonly T[], frameId: string): T[] {
    return elements.filter((el) => el.frameId === frameId);
}

// When the active frame is gone (a peer's delete, an undo of the add), the frame now at its position takes over,
// clamped to the ends, so deleting the last slide steps back. '' means the deck has no frames at all.
export function nearestFrameId(frames: VectorFrame[], activeId: string, lastIndex: number): string {
    if (frames.length === 0) return '';
    if (frames.some((frame) => frame.id === activeId)) return activeId;
    const at = Math.min(Math.max(lastIndex, 0), frames.length - 1);
    return frames[at].id;
}

// The frame and every frame after it, in stored order — the "this and following" scope. An unknown
// id selects nothing rather than the whole deck, so a stale id can't apply a change everywhere.
export function framesFrom(frames: VectorFrame[], frameId: string): VectorFrame[] {
    const at = frames.findIndex((frame) => frame.id === frameId);
    return at === -1 ? [] : frames.slice(at);
}
