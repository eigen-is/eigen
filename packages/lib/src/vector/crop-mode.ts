// The math of cropping a picture by hand: a frame that shows part of a picture, and the whole picture around it. A
// handle moves the frame while the picture holds still on screen, and a drag, an arrow key or a zoom moves or scales the
// picture under a still frame. It works along the frame's own turned axes and on the picture as seen, so after its
// flips. Every crop it answers can be stored, and it says which fields a drop stores. Every host of a crop mode asks
// it, such as the canvas.

import type { Box } from './geometry';
import { boxCenter, ORIGIN, rotatePoint } from './geometry';
import type { ImageCrop } from './image-crop';
import {
    fitCrop,
    MAX_CROP_RATIO,
    MIN_CROP_SIDE,
    NO_CROP,
    parseCrop,
    roundCropShare,
    serializeCrop,
} from './image-crop';
import type { ImageSize } from './image-fit';
import { clamp } from './outline';
import type { VectorImageElement } from './types';

type CropFlips = Pick<VectorImageElement, 'flipH' | 'flipV'>;
export type CropDraft = { frame: Box; crop: ImageCrop };
// `next` is where a handle puts the frame. `dx` and `dy` are how far the picture's middle moved since the drag began, in
// scene units, and a zoom also has the `scale` about that middle.
export type CropChange = { kind: 'frame'; next: Box } | { kind: 'photo'; dx: number; dy: number; scale?: number };

// The stored bounds, a step of the rounding inside them.
const MAX_SIDE = 0.99999;
const MIN_KEPT = 1 / MAX_CROP_RATIO + 0.00001;
// In scene units. Turning a point back and forth leaves less than this.
const MOVED = 0.001;

// The crop a picture is drawn with now, stored or from its fit. Null while a fitted picture's own size isn't known yet.
// A size of null is a picture that has none, such as some SVGs, which counts as its box.
export function drawnCrop(
    { crop, objectFit, width, height }: Pick<VectorImageElement, 'crop' | 'objectFit' | 'width' | 'height'>,
    size: ImageSize | null | undefined,
): ImageCrop | null {
    const stored = parseCrop(crop);
    if (stored) return stored;
    if (objectFit === 'fill' || size === null) return NO_CROP;
    const fitted = size && fitCrop(objectFit, size, { width, height });
    return fitted ? (parseCrop(serializeCrop(fitted)) ?? NO_CROP) : null;
}

export function applyCropChange(start: CropDraft, change: CropChange, flips: CropFlips): CropDraft {
    const { x, y } = seenAxes(start, flips);
    if (change.kind === 'photo') {
        const move = rotatePoint({ x: change.dx, y: change.dy }, ORIGIN, -start.frame.angle);
        if (change.scale === undefined) {
            return { frame: start.frame, crop: cropOf(movePhoto(x, move.x), movePhoto(y, move.y), flips) };
        }
        const across = zoomPath(x, move.x, change.scale);
        const down = zoomPath(y, move.y, change.scale);
        const t = Math.min(across.end, down.end);
        return { frame: start.frame, crop: cropOf(across.at(t), down.at(t), flips) };
    }
    const to = spansOf(start.frame, change.next);
    const across = moveFrame(x, to.x);
    const down = moveFrame(y, to.y);
    const held = across.span !== to.x || down.span !== to.y;
    return {
        frame: held ? boxOf(start.frame, across.span, down.span) : change.next,
        crop: cropOf(across, down, flips),
    };
}

// The fields a drop stores, or null where nothing changed. A crop only fits the frame it was made for, so a handle
// writes both sides with it, even one that held still: beside a peer's side it would squash the picture.
export function cropWrites(
    change: CropChange,
    start: CropDraft,
    next: CropDraft,
): ({ crop: string } & Partial<Box>) | null {
    const crop = serializeCrop(next.crop) ?? '';
    if (crop === serializeCrop(start.crop)) return null;
    if (change.kind === 'photo') return { crop };
    const { x, y, width, height } = next.frame;
    return { crop, width, height, ...(x !== start.frame.x && { x }), ...(y !== start.frame.y && { y }) };
}

// The whole picture's box in the scene, turned as its frame is.
export function photoBox(draft: CropDraft, flips: CropFlips): Box {
    const { x, y } = seenAxes(draft, flips);
    return boxOf(draft.frame, photoSpan(x), photoSpan(y));
}

// The frame, with each edge that moved held to an edge of the picture within `threshold` scene units.
export function snapFrameToPhoto(start: CropDraft, next: Box, flips: CropFlips, threshold: number): Box {
    const { x, y } = seenAxes(start, flips);
    const to = spansOf(start.frame, next);
    const across = snapSpan(x, to.x, threshold);
    const down = snapSpan(y, to.y, threshold);
    return across === to.x && down === to.y ? next : boxOf(start.frame, across, down);
}

// The picture's move, with an edge of the picture held flush to the frame's within `threshold` scene units.
export function snapPhotoToFrame(
    start: CropDraft,
    { dx, dy }: { dx: number; dy: number },
    flips: CropFlips,
    threshold: number,
): { dx: number; dy: number } {
    const { angle } = start.frame;
    const { x, y } = seenAxes(start, flips);
    const move = rotatePoint({ x: dx, y: dy }, ORIGIN, -angle);
    const flush = (axis: Axis) => [axis.before * axis.photo, -axis.after * axis.photo];
    const snapped = { x: nearest(move.x, flush(x), threshold), y: nearest(move.y, flush(y), threshold) };
    const { x: sx, y: sy } = rotatePoint(snapped, ORIGIN, angle);
    return { dx: sx, dy: sy };
}

// The zoom that takes the picture to the box `next`, or to where an edge that moved is flush with the frame's if every
// edge is within `threshold` scene units of that. A wide picture would else leap sideways to close a small gap above it.
export function snapZoomToFrame(
    start: CropDraft,
    next: Box,
    flips: CropFlips,
    threshold: number,
): { dx: number; dy: number; scale: number } {
    const { x, y } = seenAxes(start, flips);
    const to = spansOf(start.frame, next);
    const gaps = [...edgeGaps(x, to.x), ...edgeGaps(y, to.y)].filter(({ was, now }) => Math.abs(now - was) > MOVED);
    const furthest = Math.max(...gaps.map(({ was, now }) => Math.abs(now - was)));
    const flush = gaps.map(({ was, now }) => was / (was - now));
    const t = nearest(1, flush, threshold / furthest);
    const from = photoBox(start, flips);
    const [middle, moved] = [boxCenter(from), boxCenter(next)];
    return {
        dx: (moved.x - middle.x) * t,
        dy: (moved.y - middle.y) * t,
        scale: 1 + (next.width / from.width - 1) * t,
    };
}

// One axis of the crop as seen: the shares cut off before and after the frame, half the frame and the whole picture's
// length. Positions along it count from the middle of the frame the drag began with.
type Cuts = { before: number; after: number };
type Axis = Cuts & { half: number; photo: number };
type Span = { from: number; to: number };

function seenAxes({ frame, crop: { l, t, r, b } }: CropDraft, { flipH, flipV }: CropFlips): { x: Axis; y: Axis } {
    const axis = (before: number, after: number, length: number) => ({
        before,
        after,
        half: length / 2,
        photo: length / (1 - before - after),
    });
    return {
        x: flipH ? axis(r, l, frame.width) : axis(l, r, frame.width),
        y: flipV ? axis(b, t, frame.height) : axis(t, b, frame.height),
    };
}

function cropOf(across: Cuts, down: Cuts, { flipH, flipV }: CropFlips): ImageCrop {
    const [l, r] = flipH ? [across.after, across.before] : [across.before, across.after];
    const [t, b] = flipV ? [down.after, down.before] : [down.before, down.after];
    return { l: roundCropShare(l), t: roundCropShare(t), r: roundCropShare(r), b: roundCropShare(b) };
}

// Both cuts take the same rounded step, so the picture keeps its size however often it moves.
function movePhoto({ before, after, photo }: Axis, distance: number): Cuts {
    const least = Math.max(MIN_CROP_SIDE - before, after - MAX_SIDE);
    const most = Math.min(MAX_SIDE - before, after - MIN_CROP_SIDE);
    const step = clamp(roundCropShare(-distance / photo), least, most);
    return { before: before + step, after: after - step };
}

// A zoom goes in a straight line from the picture as it is, at 0, to the one asked for, at 1. `end` is how far this axis
// can go within the bounds. Both axes stop at the same point, so the ratio and the fixed corner hold there too.
function zoomPath({ before, after, photo }: Axis, distance: number, scale: number) {
    const growth = scale - 1;
    // How much each cut gains at 1, as a share of the picture's length at 0.
    const gain = { before: growth / 2 - distance / photo, after: growth / 2 + distance / photo };
    // What is left of each bound at 0, and what that gains at 1.
    const room = [
        [before - MIN_CROP_SIDE, gain.before - MIN_CROP_SIDE * growth],
        [after - MIN_CROP_SIDE, gain.after - MIN_CROP_SIDE * growth],
        [MAX_SIDE - before, MAX_SIDE * growth - gain.before],
        [MAX_SIDE - after, MAX_SIDE * growth - gain.after],
        [1 - before - after - MIN_KEPT, -MIN_KEPT * growth],
    ];
    return {
        end: Math.min(1, ...room.map(([left, gained]) => (left + gained < 0 ? Math.max(0, -left / gained) : 1))),
        at: (t: number): Cuts => ({
            before: (before + gain.before * t) / (1 + growth * t),
            after: (after + gain.after * t) / (1 + growth * t),
        }),
    };
}

// The cuts that hold the picture still while the frame's edges move to `to`, and the span they allow.
function moveFrame({ before, after, half, photo }: Axis, to: Span): Cuts & { span: Span } {
    const wanted = { before: before + (to.from + half) / photo, after: after + (half - to.to) / photo };
    const cuts = {
        before: clamp(wanted.before, MIN_CROP_SIDE, MAX_SIDE),
        after: clamp(wanted.after, MIN_CROP_SIDE, MAX_SIDE),
    };
    const least = Math.min(MIN_KEPT, 1 - before - after);
    if (1 - cuts.before - cuts.after < least) {
        if (Math.abs(to.from + half) > MOVED) cuts.before = 1 - least - cuts.after;
        else cuts.after = 1 - least - cuts.before;
    }
    if (cuts.before === wanted.before && cuts.after === wanted.after) return { ...cuts, span: to };
    return {
        ...cuts,
        span: { from: (cuts.before - before) * photo - half, to: half - (cuts.after - after) * photo },
    };
}

function photoSpan({ before, after, half, photo }: Axis): Span {
    return { from: -half - before * photo, to: half + after * photo };
}

// How far each edge of the picture is from the same edge of the frame, before a zoom to `to` and after it.
function edgeGaps(axis: Axis, to: Span): { was: number; now: number }[] {
    const { from: start, to: end } = photoSpan(axis);
    return [
        { was: start + axis.half, now: to.from + axis.half },
        { was: end - axis.half, now: to.to - axis.half },
    ];
}

function snapSpan(axis: Axis, span: Span, threshold: number): Span {
    const { half } = axis;
    const photo = photoSpan(axis);
    const edges = [photo.from, photo.to];
    const from = Math.abs(span.from + half) > MOVED ? nearest(span.from, edges, threshold) : span.from;
    const to = Math.abs(span.to - half) > MOVED ? nearest(span.to, edges, threshold) : span.to;
    return from === span.from && to === span.to ? span : { from, to };
}

function nearest(value: number, edges: number[], threshold: number): number {
    const [closest = value] = edges.toSorted((a, b) => Math.abs(a - value) - Math.abs(b - value));
    return Math.abs(closest - value) < threshold ? closest : value;
}

// Where `box` lies along the axes of `frame`, which has the same turn.
function spansOf(frame: Box, box: Box): { x: Span; y: Span } {
    const at = rotatePoint(boxCenter(box), boxCenter(frame), -frame.angle);
    const x = at.x - boxCenter(frame).x;
    const y = at.y - boxCenter(frame).y;
    return {
        x: { from: x - box.width / 2, to: x + box.width / 2 },
        y: { from: y - box.height / 2, to: y + box.height / 2 },
    };
}

function boxOf(frame: Box, x: Span, y: Span): Box {
    const middle = boxCenter(frame);
    const width = x.to - x.from;
    const height = y.to - y.from;
    const center = rotatePoint(
        { x: middle.x + (x.from + x.to) / 2, y: middle.y + (y.from + y.to) / 2 },
        middle,
        frame.angle,
    );
    return { x: center.x - width / 2, y: center.y - height / 2, width, height, angle: frame.angle };
}
