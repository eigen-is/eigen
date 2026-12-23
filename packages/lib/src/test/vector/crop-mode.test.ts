// Cropping by hand, checked against where every surface draws a point of the picture: placed, mirrored, then turned.
import { describe, expect, test } from 'bun:test';
import type { CropDraft } from '../../vector/crop-mode';
import { applyCropChange, drawnCrop, snapFrameToPhoto, snapPhotoToFrame } from '../../vector/crop-mode';
import type { Box, Point } from '../../vector/geometry';
import { boxCenter, resizeRotatedRect, rotatePoint } from '../../vector/geometry';
import { cropPlacement, parseCrop, serializeCrop } from '../../vector/image-crop';

type Flips = { flipH: boolean; flipV: boolean };
const FLIPS: Flips[] = [false, true].flatMap((flipH) => [false, true].map((flipV) => ({ flipH, flipV })));
const TURNS = [0, 30, 90, 215];
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const NONE: Flips = { flipH: false, flipV: false };
const FREE = { fromCenter: false, keepAspect: false };

const draft = (angle = 0): CropDraft => ({
    frame: { x: 100, y: 50, width: 200, height: 120, angle },
    crop: { l: 0.25, t: 0.1, r: 0.25, b: 0.3 },
});

// Where a point of the source, as shares of it, lands in the scene.
function seen({ frame, crop }: CropDraft, { flipH, flipV }: Flips, [u, v]: [number, number]): Point {
    const at = cropPlacement(crop);
    const x = (at.x + u * at.width) * frame.width;
    const y = (at.y + v * at.height) * frame.height;
    const mirrored = { x: frame.x + (flipH ? frame.width - x : x), y: frame.y + (flipV ? frame.height - y : y) };
    return rotatePoint(mirrored, boxCenter(frame), frame.angle);
}
const CORNERS: [number, number][] = [
    [0, 0],
    [1, 1],
];
// A crop is stored to five decimals, so a small frame on a big picture is a few hundredths of a unit off.
const near = (a: Point, b: Point) => {
    expect(Math.abs(a.x - b.x)).toBeLessThan(0.05);
    expect(Math.abs(a.y - b.y)).toBeLessThan(0.05);
};
const resized = (start: CropDraft, handle: string, dx: number, dy: number): Box =>
    resizeRotatedRect(`resize-${handle}`, dx, dy, start.frame, FREE, 1);

const cases = TURNS.flatMap((angle) => FLIPS.map((flips) => ({ angle, ...flips })));

describe.each(cases)('a picture at $angle degrees, flipped $flipH and $flipV', ({ angle, ...flips }) => {
    test.each(HANDLES)('holds still on screen while the %s handle moves the frame', (handle) => {
        const start = draft(angle);
        for (const [dx, dy] of [
            [31, 17],
            [-48, -26],
            [-160, -90],
        ]) {
            const next = resized(start, handle, dx, dy);
            const result = applyCropChange(start, { kind: 'frame', next }, flips);
            expect(result.frame).toEqual(next);
            expect(parseCrop(serializeCrop(result.crop))).toEqual(result.crop);
            for (const corner of CORNERS) near(seen(result, flips, corner), seen(start, flips, corner));
        }
    });

    test('follows a drag under a still frame', () => {
        const start = draft(angle);
        const result = applyCropChange(start, { kind: 'photo', dx: 12, dy: -7 }, flips);
        expect(result.frame).toEqual(start.frame);
        for (const corner of CORNERS) {
            const from = seen(start, flips, corner);
            near(seen(result, flips, corner), { x: from.x + 12, y: from.y - 7 });
        }
    });

    test('is whole again once every handle is dragged back to its edges', () => {
        const start = draft(angle);
        // The whole picture is 400 × 200 around this frame, and the snap takes the last bit.
        const corner = angle === 0 ? 1 : 0.5;
        let now = start;
        for (const [handle, x, y] of [
            ['nw', -100, flips.flipV ? -60 : -20],
            ['se', 100, flips.flipV ? 20 : 60],
        ] as const) {
            const move = rotatePoint({ x: x + corner, y: y + corner }, { x: 0, y: 0 }, angle);
            const next = snapFrameToPhoto(now, resized(now, handle, move.x, move.y), flips, 4);
            now = applyCropChange(now, { kind: 'frame', next }, flips);
        }
        expect(serializeCrop(now.crop)).toBe('');
        expect([now.frame.width, now.frame.height].map(Math.round)).toEqual([400, 200]);
    });
});

describe('the bounds of a stored crop', () => {
    const start: CropDraft = {
        frame: { x: 0, y: 0, width: 100, height: 100, angle: 0 },
        crop: { l: 0.5, t: 0, r: -0.5, b: 0 },
    };

    test('a handle stops before the frame leaves the picture', () => {
        const next = resized(start, 'w', 80, 0);
        const result = applyCropChange(start, { kind: 'frame', next }, NONE);
        expect(result.frame.x).toBeCloseTo(50, 2);
        expect(result.frame.x + result.frame.width).toBeCloseTo(100, 8);
        expect(serializeCrop(result.crop)).toBe('0.99999 0 -0.5 0');
    });

    test('a handle stops at the largest frame', () => {
        const next = resized(start, 'e', 500_000, 0);
        const result = applyCropChange(start, { kind: 'frame', next }, NONE);
        expect(result.crop.r).toBe(-1000);
        expect(result.frame.width).toBeCloseTo(100_050, 6);
    });

    test.each(['e', 'w'])('a %s handle stops at the smallest part of a picture', (handle) => {
        const small: CropDraft = { frame: start.frame, crop: { l: 0.4, t: 0, r: 0.59, b: 0 } };
        const next = resized(small, handle, handle === 'e' ? -99.9 : 99.9, 0);
        const result = applyCropChange(small, { kind: 'frame', next: { ...next, width: 0.1 } }, NONE);
        expect(serializeCrop(result.crop)).not.toBeNull();
        expect(result.frame.width).toBeCloseTo(5.1, 1);
        const { x, width } = result.frame;
        expect(handle === 'e' ? x : x + width).toBeCloseTo(handle === 'e' ? 0 : next.x + 0.1, 8);
    });

    test('a handle leaves the other axis alone, also at the smallest part', () => {
        const least: CropDraft = { frame: start.frame, crop: { l: 0.3, t: 0, r: 0.6995, b: 0 } };
        const next = resized(least, 's', 0, -20);
        const result = applyCropChange(least, { kind: 'frame', next }, NONE);
        expect(result).toEqual({ frame: next, crop: { ...least.crop, b: 0.2 } });
    });

    test.each([
        ['right', 1e6, '-0.49999 0 0.99999 0'],
        ['left', -1e6, '0.99999 0 -0.49999 0'],
    ])('a picture dragged far %s stays under the frame', (_, dx, crop) => {
        const half: CropDraft = { frame: start.frame, crop: { l: 0.25, t: 0, r: 0.25, b: 0 } };
        expect(serializeCrop(applyCropChange(half, { kind: 'photo', dx, dy: 0 }, NONE).crop)).toBe(crop);
    });

    test('a picture keeps its size however often it moves, also at the smallest part', () => {
        let now: CropDraft = { frame: start.frame, crop: { l: 0.3, t: 0, r: 0.6995, b: 0 } };
        for (let i = 0; i < 50; i++) now = applyCropChange(now, { kind: 'photo', dx: 1.3, dy: 0 }, NONE);
        expect(1 - now.crop.l - now.crop.r).toBeCloseTo(0.0005, 10);
        expect(serializeCrop(now.crop)).not.toBeNull();
    });
});

test('a move of exactly half a step of the rounding keeps the size of the picture', () => {
    const start: CropDraft = {
        frame: { x: 0, y: 0, width: 100, height: 100, angle: 0 },
        crop: { l: 0.25, t: 0, r: 0.25, b: 0 },
    };
    const { crop } = applyCropChange(start, { kind: 'photo', dx: -0.001, dy: 0 }, NONE);
    expect(serializeCrop(crop)).toBe('0.25001 0 0.24999 0');
});

describe('snapping', () => {
    const start = draft();

    test('a frame edge that moved snaps to the edge of the picture, and one that did not stays', () => {
        const flush: CropDraft = { frame: start.frame, crop: { l: 0.49, t: 0.01, r: 0.01, b: 0.3 } };
        const next = resized(flush, 'w', -193, 0);
        const snapped = snapFrameToPhoto(flush, next, NONE, 5);
        expect(snapped).toEqual({ ...flush.frame, x: -96, width: 396 });
        expect(snapFrameToPhoto(flush, next, NONE, 2)).toEqual(next);
    });

    test.each([
        ['its left edge to the left of the frame', 97, 100],
        ['its right edge to the right of the frame', -98, -100],
        ['neither when both are further away', 60, 60],
    ])('a dragged picture snaps %s', (_, dx, snapped) => {
        expect(snapPhotoToFrame(start, { dx, dy: 0 }, NONE, 5).dx).toBeCloseTo(snapped, 8);
    });

    test('a turned picture snaps along its own axes', () => {
        const turned = draft(90);
        const { dx, dy } = snapPhotoToFrame(turned, { dx: 0, dy: 97 }, NONE, 5);
        expect([dx, dy].map(Math.round)).toEqual([0, 100]);
    });
});

describe('the crop a picture is drawn with', () => {
    const box = { width: 200, height: 200 };
    const wide = { width: 400, height: 100 };
    test.each([
        ['its own crop, whatever its size', { ...box, crop: '0.1 0 0 0', objectFit: 'fill' }, undefined, '0.1 0 0 0'],
        ['the whole of a stretched one', { ...box, crop: '', objectFit: 'fill' }, undefined, ''],
        ['a fitted one with space around it', { ...box, crop: '', objectFit: 'contain' }, wide, '0 -1.5 0 -1.5'],
        ['a filled one cut to its box', { ...box, crop: '', objectFit: 'cover' }, wide, '0.375 0 0.375 0'],
    ] as const)('is %s', (_, picture, size, crop) => {
        const drawn = drawnCrop(picture, size);
        expect(drawn && serializeCrop(drawn)).toBe(crop);
    });

    test('is the whole of a fitted one that has no size of its own', () => {
        expect(drawnCrop({ ...box, crop: '', objectFit: 'contain' }, null)).toEqual({ l: 0, t: 0, r: 0, b: 0 });
    });

    test.each(['contain', 'cover'] as const)('is not known for %s before its size is', (objectFit) => {
        expect(drawnCrop({ ...box, crop: '', objectFit }, undefined)).toBeNull();
    });
});
