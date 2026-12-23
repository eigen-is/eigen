// Boxes on the canvas, for the frame that patches the one before: what two of them share, what is left of one around
// another, one moved or shrunk, two joined into one, and the whole device pixels a box in CSS pixels takes.

// A rect, its end exclusive. A layer's box is in CSS pixels; what a patch moves and repaints is in device pixels, so
// it lands on whole pixels.
export type Box = { x0: number; y0: number; x1: number; y1: number };

// The device pixels a CSS box touches, and those it covers whole. They differ only at a fractional pixel
// ratio, where two boxes that meet share a pixel.
export function coveredPixels(box: Box, dpr: number): Box {
    return {
        x0: Math.floor(box.x0 * dpr),
        y0: Math.floor(box.y0 * dpr),
        x1: Math.ceil(box.x1 * dpr),
        y1: Math.ceil(box.y1 * dpr),
    };
}

export function wholePixels(box: Box, dpr: number): Box {
    return {
        x0: Math.ceil(box.x0 * dpr),
        y0: Math.ceil(box.y0 * dpr),
        x1: Math.floor(box.x1 * dpr),
        y1: Math.floor(box.y1 * dpr),
    };
}

export function intersect(a: Box, b: Box): Box | undefined {
    const box = {
        x0: Math.max(a.x0, b.x0),
        y0: Math.max(a.y0, b.y0),
        x1: Math.min(a.x1, b.x1),
        y1: Math.min(a.y1, b.y1),
    };
    return box.x0 < box.x1 && box.y0 < box.y1 ? box : undefined;
}

// Adds a box, as one with a box it lies against along a whole side, such as a header's strip beside the cells': each
// box costs a paint of its margin and a copy. Two panes that share a line of pixels list it twice, which is one too.
export function join(boxes: Box[], box: Box) {
    const at = boxes.findIndex(
        (other) =>
            (other.y0 === box.y0 && other.y1 === box.y1 && other.x0 <= box.x1 && box.x0 <= other.x1) ||
            (other.x0 === box.x0 && other.x1 === box.x1 && other.y0 <= box.y1 && box.y0 <= other.y1),
    );
    if (at < 0) {
        boxes.push(box);
        return;
    }
    const [other] = boxes.splice(at, 1);
    join(boxes, {
        x0: Math.min(other.x0, box.x0),
        y0: Math.min(other.y0, box.y0),
        x1: Math.max(other.x1, box.x1),
        y1: Math.max(other.y1, box.y1),
    });
}

export function translate(box: Box, x: number, y: number): Box {
    return { x0: box.x0 + x, y0: box.y0 + y, x1: box.x1 + x, y1: box.y1 + y };
}

// Shrinks a box by `byX` at its left and right and `byY` at its top and bottom, except on a side that lies
// on the canvas edge: a pane runs on past it, so its pixels there are like those in its middle.
export function shrink(box: Box, byX: number, byY: number, bounds: Box): Box | undefined {
    return intersect(
        {
            x0: box.x0 <= bounds.x0 ? box.x0 : box.x0 + byX,
            y0: box.y0 <= bounds.y0 ? box.y0 : box.y0 + byY,
            x1: box.x1 >= bounds.x1 ? box.x1 : box.x1 - byX,
            y1: box.y1 >= bounds.y1 ? box.y1 : box.y1 - byY,
        },
        bounds,
    );
}

// The parts of `outer` that `hole` leaves, as up to four boxes: above, below, left and right of it.
export function subtract(outer: Box, hole: Box | undefined): Box[] {
    if (!hole) return [outer];
    const parts = [
        { x0: outer.x0, y0: outer.y0, x1: outer.x1, y1: hole.y0 },
        { x0: outer.x0, y0: hole.y1, x1: outer.x1, y1: outer.y1 },
        { x0: outer.x0, y0: hole.y0, x1: hole.x0, y1: hole.y1 },
        { x0: hole.x1, y0: hole.y0, x1: outer.x1, y1: hole.y1 },
    ];
    return parts.filter((part) => part.x0 < part.x1 && part.y0 < part.y1);
}
