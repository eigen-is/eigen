// The stored crop of a picture: which part of the source its frame shows. A crop is one string of four numbers, so two
// people who crop at once never mix halves of two crops, and the reader takes only the text the writer writes. It also
// says where the whole picture lies around its frame, which every surface that draws a picture asks, such as the canvas.

// The share of the source cut off each side, before any flip. A negative side is empty space past that edge.
export type ImageCrop = { l: number; t: number; r: number; b: number };

// How many times larger than its frame a picture may be, or smaller when a crop leaves empty space on both sides.
export const MAX_CROP_RATIO = 2001;
const MIN_SIDE = -(MAX_CROP_RATIO - 1) / 2;

export function parseCrop(value: unknown): ImageCrop | null {
    if (typeof value !== 'string' || value === '') return null;
    const [l, t, r, b] = value.split(' ', 4).map(Number);
    const crop = { l, t, r, b };
    return serializeCrop(crop) === value ? crop : null;
}

// '' is no crop, also for a crop the bounds refuse.
export function serializeCrop(crop: ImageCrop): string {
    const [l, t, r, b] = [crop.l, crop.t, crop.r, crop.b].map(round5);
    const sides = [l, t, r, b];
    const inBounds =
        sides.every((side) => side >= MIN_SIDE && side < 1) && Math.min(1 - l - r, 1 - t - b) >= 1 / MAX_CROP_RATIO;
    return inBounds && sides.some((side) => side !== 0) ? sides.join(' ') : '';
}

// The whole picture's box as shares of the frame's width and height, from the frame's top left.
export function cropPlacement({ l, t, r, b }: ImageCrop): { x: number; y: number; width: number; height: number } {
    const width = 1 / (1 - l - r);
    const height = 1 / (1 - t - b);
    return { x: -l * width, y: -t * height, width, height };
}

// Office counts a share in 100,000ths.
function round5(n: number): number {
    return Math.round(n * 100_000) / 100_000;
}
