// The stored crop of a picture: which part of the source its frame shows. A crop is one string of four numbers, so two
// people who crop at once never mix halves of two crops, and the reader takes only the text the writer writes. It also
// says where the whole picture lies around its frame, which every surface that draws a picture asks, such as the canvas,
// which crop draws a fitted picture, for a format that knows no fit, such as pptx, and when and how Reset image gives a
// picture its own shape back.

import type { ImageSize } from './image-fit';
import type { ObjectFit } from './types';

// The share of the source cut off each side, before any flip. A negative side is empty space past that edge.
export type ImageCrop = { l: number; t: number; r: number; b: number };
export const NO_CROP: ImageCrop = { l: 0, t: 0, r: 0, b: 0 };

// How many times larger than its frame a picture may be, or smaller when a crop leaves empty space on both sides.
export const MAX_CROP_RATIO = 2001;
export const MIN_CROP_SIDE = -(MAX_CROP_RATIO - 1) / 2;

export function parseCrop(value: unknown): ImageCrop | null {
    if (typeof value !== 'string' || value === '') return null;
    const [l, t, r, b] = value.split(' ', 4).map(Number);
    const crop = { l, t, r, b };
    return serializeCrop(crop) === value ? crop : null;
}

// '' is no crop, and null one the bounds refuse, such as a crop that leaves nothing.
export function serializeCrop(crop: ImageCrop): string | null {
    const sides = [crop.l, crop.t, crop.r, crop.b].map(roundCropShare);
    if (sides.every((side) => side === 0)) return '';
    const [l, t, r, b] = sides;
    const inBounds =
        sides.every((side) => side >= MIN_CROP_SIDE && side < 1) &&
        Math.min(1 - l - r, 1 - t - b) >= 1 / MAX_CROP_RATIO;
    return inBounds ? sides.join(' ') : null;
}

// The whole picture's box as shares of the frame's width and height, from the frame's top left.
export function cropPlacement({ l, t, r, b }: ImageCrop): { x: number; y: number; width: number; height: number } {
    const width = 1 / (1 - l - r);
    const height = 1 / (1 - t - b);
    return { x: -l * width, y: -t * height, width, height };
}

// The whole picture's place in the box that clips it, as CSS. Page styles such as Tailwind's cap an image at its
// parent's width, which a cropped one is wider than.
export function cropCss(crop: ImageCrop): {
    position: 'absolute';
    left: string;
    top: string;
    width: string;
    height: string;
    maxWidth: 'none';
} {
    const { x, y, width, height } = cropPlacement(crop);
    return {
        position: 'absolute',
        left: `${x * 100}%`,
        top: `${y * 100}%`,
        width: `${width * 100}%`,
        height: `${height * 100}%`,
        maxWidth: 'none',
    };
}

// The crop that draws a picture of this size in the box as the fit does. A fit past the ratio a stored crop allows is
// drawn at it. Null for a stretched picture and one whose size isn't known.
export function fitCrop(fit: ObjectFit, picture: Partial<ImageSize>, box: ImageSize): ImageCrop | null {
    if (fit === 'fill' || !picture.width || !picture.height || box.width <= 0 || box.height <= 0) return null;
    const ratio = picture.width / picture.height / (box.width / box.height);
    // Cover acts on the axis where the picture overshoots its box, and contain on the other.
    const across = ratio > 1 === (fit === 'cover');
    const kept = Math.min(Math.max(across ? 1 / ratio : ratio, 1 / MAX_CROP_RATIO), MAX_CROP_RATIO);
    const inset = (1 - kept) / 2;
    return across ? { l: inset, t: 0, r: inset, b: 0 } : { l: 0, t: inset, r: 0, b: inset };
}

// Whether Reset image has something to do: a crop, or a box of another ratio than the picture's. A box with one side
// rounded to a pixel is still at the picture's ratio.
export function isReshaped({ crop, width, height }: { crop?: string | null } & ImageSize, picture: ImageSize): boolean {
    const ratio = picture.width / picture.height;
    return !!crop || (Math.abs(height - width / ratio) >= 1 && Math.abs(width - height * ratio) >= 1);
}

// The frame of a picture after Reset image: the picture's own ratio gives the height, and the width and the middle hold
// still, as in Google Slides.
export function uncroppedFrame(
    { y, width, height }: { y: number } & ImageSize,
    picture: ImageSize,
): { y: number; height: number } {
    const own = (width * picture.height) / picture.width;
    return { y: y + (height - own) / 2, height: own };
}

// Office counts a share in 100,000ths.
export function roundCropShare(n: number): number {
    return Math.round(n * 100_000) / 100_000;
}
