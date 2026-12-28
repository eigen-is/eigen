// What reading a deck takes and gives, whatever the file's format: the slides and their pictures, the page they take,
// where a slide of the file's size lands in it, and what a walk over the deck shares. Each format's reader opens its
// file with these, and the import step writes what comes back as a Yjs update.

import type { BackgroundFill } from '@workspace/lib/types/background';
import type { Box, NewVectorElement, SlidePage } from '@workspace/lib/vector';
import { MAX_SLIDE_WIDTH, MIN_SLIDE_WIDTH, nearestSlideSize, normalizeAngle, SLIDE_SIZES } from '@workspace/lib/vector';
import type { CountedWarningCode, TransformWarning } from '../../document/transform/protocol';
import type { ImportedMedia } from '../media';
import type { DeckSize } from './elements';

export const MAX_SLIDES = 500;
// How deep groups may nest: past it the file is refused.
export const MAX_GROUP_DEPTH = 32;
// A slide's name is one line.
export const SLIDE_NAME_MAX_LENGTH = 100;

export type ReadSlide = {
    name: string;
    background: BackgroundFill | null;
    // LightEditor HTML, '' for none.
    notes: string;
    elements: NewVectorElement[];
};

export type ReadDeck = {
    slides: ReadSlide[];
    media: ImportedMedia[];
    warnings: TransformWarning[];
    // The page a Convert's new deck takes: the slide size nearest the file's own, and the width that keeps the file's pt
    // per px. An Import's is the open deck's.
    page: SlidePage;
};

// The page is the open deck's on an inserting Import…, which the file is fitted into, and none on a Convert or a
// replace, whose deck takes the file's own.
export type ReadOptions = { deck?: SlidePage; maxMediaBytes: number };

export type SlideFit = {
    page: SlidePage;
    // The frame's px per unit of the file, where the slide's origin lands in the frame, and the slide's extent there.
    scale: number;
    offset: { x: number; y: number };
    slide: { width: number; height: number };
};

// What a walk over one deck shares, whatever the format: where its slides land, how much it may hold, and its losses.
export type DeckWalkBase = Omit<SlideFit, 'page'> &
    DeckSize & {
        // The deck's width in pt, whose half points a text size snaps to.
        slideWidth: number;
        // Counts what the import leaves out or draws simpler, once for the part of the file it is in, such as a shape,
        // however many slides show it.
        lost(code: CountedWarningCode, source: object): void;
    };

// `width` and `height` are the file's slide in its own unit, as many of them to a point as `unitsPerPoint`.
export function fitSlide(
    width: number,
    height: number,
    unitsPerPoint: number,
    openDeck: SlidePage | undefined,
): SlideFit {
    const slideSize = openDeck?.slideSize ?? nearestSlideSize(width, height);
    const frame = SLIDE_SIZES[slideSize];
    // A Convert's frame is as wide as the file's slide, or wider where the file's is taller than the frame's shape,
    // held to PowerPoint's range.
    const fitted = Math.max(width, (height * frame.width) / frame.height) / unitsPerPoint;
    const page = openDeck ?? {
        slideSize,
        slideWidth: Math.min(MAX_SLIDE_WIDTH, Math.max(MIN_SLIDE_WIDTH, fitted)),
    };
    // Centered. An Import letterboxes the whole slide into the open deck's frame; a Convert's shapes take its deck's pt
    // per px, so a pt stays a pt, and a slide the range held overhangs its frame or sits inside it.
    const scale = openDeck
        ? Math.min(frame.width / width, frame.height / height)
        : frame.width / (page.slideWidth * unitsPerPoint);
    return {
        page,
        scale,
        offset: { x: (frame.width - width * scale) / 2, y: (frame.height - height * scale) / 2 },
        slide: { width: width * scale, height: height * scale },
    };
}

// A box wholly off the slide, such as a master's guide copied onto every slide, would be stored unseen past the frame
// or drawn in the bands beside a letterboxed slide. A box a group scaled past what a double holds is on no slide.
export function onSlide(box: Box, { offset, slide }: Pick<SlideFit, 'offset' | 'slide'>): boolean {
    if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) return false;
    const r = (box.angle * Math.PI) / 180;
    const [cos, sin] = [Math.abs(Math.cos(r)), Math.abs(Math.sin(r))];
    const [halfWidth, halfHeight] = [
        (box.width * cos + box.height * sin) / 2,
        (box.width * sin + box.height * cos) / 2,
    ];
    const [cx, cy] = [box.x + box.width / 2 - offset.x, box.y + box.height / 2 - offset.y];
    return (
        cx + halfWidth >= 0 && cx - halfWidth <= slide.width && cy + halfHeight >= 0 && cy - halfHeight <= slide.height
    );
}

// A box turned about its center: a quarter turn, or three, swaps its sides.
export function turned(box: Box, turn: number): Box {
    if (turn === 0) return box;
    const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
    const [width, height] = turn % 180 === 0 ? [box.width, box.height] : [box.height, box.width];
    return { x: cx - width / 2, y: cy - height / 2, width, height, angle: normalizeAngle(box.angle + turn) };
}
