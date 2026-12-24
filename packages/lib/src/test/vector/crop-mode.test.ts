// Cropping by hand, checked against where every surface draws a point of the picture: placed, mirrored, then turned.
import { describe, expect, test } from 'bun:test';
import type { CropDraft } from '../../vector/crop-mode';
import {
    applyCropChange,
    drawnCrop,
    photoBox,
    snapFrameToPhoto,
    snapPhotoToFrame,
    snapZoomToFrame,
} from '../../vector/crop-mode';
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

// A drag of a corner grip of the whole picture, as the overlay reports it. A threshold of 0 never snaps.
function zoom(start: CropDraft, flips: Flips, grip: string, [dx, dy]: [number, number], alt = false, threshold = 0) {
    const opts = { fromCenter: alt, keepAspect: true };
    const next = resizeRotatedRect(`resize-${grip}`, dx, dy, photoBox(start, flips), opts, 1);
    const change = { kind: 'photo' as const, ...snapZoomToFrame(start, next, flips, threshold) };
    return { change, result: applyCropChange(start, change, flips) };
}
const cornerOf = (box: Box, grip: string): Point =>
    rotatePoint(
        { x: grip.includes('w') ? box.x : box.x + box.width, y: grip.includes('n') ? box.y : box.y + box.height },
        boxCenter(box),
        box.angle,
    );
const GRIPS = [
    { grip: 'nw', fixed: 'se', out: [-1, -1] },
    { grip: 'ne', fixed: 'sw', out: [1, -1] },
    { grip: 'sw', fixed: 'ne', out: [-1, 1] },
    { grip: 'se', fixed: 'nw', out: [1, 1] },
] as const;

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

    test('has its box where its corners are seen', () => {
        const box = photoBox(draft(angle), flips);
        expect([box.width, box.height, box.angle].map((n) => Math.round(n * 1e6) / 1e6)).toEqual([400, 200, angle]);
        near(cornerOf(box, `${flips.flipV ? 's' : 'n'}${flips.flipH ? 'e' : 'w'}`), seen(draft(angle), flips, [0, 0]));
    });

    test.each(GRIPS)(
        'zooms with the $grip grip from the $fixed corner, under a still frame',
        ({ grip, fixed, out }) => {
            const start = draft(angle);
            const whole = photoBox(start, flips);
            for (const [size, alt] of [
                [60, false],
                [-60, false],
                [60, true],
                [-60, true],
            ] as const) {
                const move = rotatePoint({ x: out[0] * size, y: out[1] * 5 }, { x: 0, y: 0 }, angle);
                const { result } = zoom(start, flips, grip, [move.x, move.y], alt);
                const zoomed = photoBox(result, flips);
                expect(result.frame).toEqual(start.frame);
                expect(parseCrop(serializeCrop(result.crop))).toEqual(result.crop);
                expect(Math.abs(zoomed.width - whole.width - (alt ? 2 : 1) * size)).toBeLessThan(0.05);
                expect(Math.abs(zoomed.width / zoomed.height - 2)).toBeLessThan(0.001);
                if (alt) near(boxCenter(zoomed), boxCenter(whole));
                else near(cornerOf(zoomed, fixed), cornerOf(whole, fixed));
            }
        },
    );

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

    test.each([
        ['large', 100, { l: -0.1, t: -0.1, r: 0.85, b: 0.6 }, 'se', 'nw', 1e6],
        ['small', 5000, { l: -4, t: -8, r: -7.5, b: -16 }, 'se', 'nw', -1e6],
        ['far out of the frame', 100, { l: 0.65, t: 0.4, r: 0.1, b: 0.1 }, 'nw', 'se', 1e6],
    ] as const)('a zoom too %s stops, and the fixed corner does not slip', (what, side, crop, grip, fixed, by) => {
        const start: CropDraft = { frame: { x: 0, y: 0, width: side, height: side, angle: 0 }, crop };
        const { result } = zoom(start, NONE, grip, [by, by]);
        expect(serializeCrop(zoom(start, NONE, grip, [by * 2, by * 2]).result.crop)).toBe(
            serializeCrop(result.crop) ?? 'refused',
        );
        const { l, t, r, b } = result.crop;
        const ends = { large: 1 - l - r, small: Math.min(l, t, r, b), 'far out of the frame': Math.max(l, t, r, b) };
        const bounds = { large: 0.00051, small: -1000, 'far out of the frame': 0.99999 };
        expect(ends[what]).toBeCloseTo(bounds[what], 6);
        const [from, to] = [photoBox(start, NONE), photoBox(result, NONE)];
        // Half a step of the rounding on each cut, on a picture this much larger than its frame.
        const slip = 0.05 + (to.width * to.width * 1e-5) / side;
        expect(Math.abs(cornerOf(to, fixed).x - cornerOf(from, fixed).x)).toBeLessThan(slip);
        expect(Math.abs(cornerOf(to, fixed).y - cornerOf(from, fixed).y)).toBeLessThan(slip);
        expect(Math.abs(to.width / to.height / (from.width / from.height) - 1)).toBeLessThan(0.02);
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

    // The whole picture is 400 × 200, from 100 left and 20 above the frame to 100 right and 60 below it.
    test.each([
        ['its right edge to the right of the frame', 'se', -97, 5, '0.33333 0.13333 0 0.06667'],
        ['its top edge to the top of the frame', 'nw', 38, 5, '0.16667 0 0.27778 0.33333'],
        ['neither when both are further away', 'se', -97, 2, '0.33003 0.13201 0.0099 0.07591'],
    ])('a zoomed picture snaps %s, and keeps its ratio', (_, grip, dx, threshold, crop) => {
        const { result } = zoom(start, NONE, grip, [dx, 0], false, threshold);
        expect(serializeCrop(result.crop)).toBe(crop);
    });

    test('a turned and flipped picture snaps a zoom along its own axes', () => {
        // Its right side is on screen below the frame, and shows the source's left.
        const { result } = zoom(draft(90), { flipH: true, flipV: false }, 'se', [0, -97], false, 5);
        expect(serializeCrop(result.crop)).toBe('0 0.13333 0.33333 0.06667');
    });

    test('a wide picture leaves its frame as soon as the grip does', () => {
        const wide: CropDraft = {
            frame: { ...start.frame, width: 1200, height: 100 },
            crop: { l: 0, t: 0, r: 0, b: 0 },
        };
        const at = (dx: number) => serializeCrop(zoom(wide, NONE, 'se', [dx, 0], false, 8).result.crop);
        expect([at(7), at(9)]).toEqual(['', '0 0 0.00744 0.00744']);
    });

    test('a press on a grip changes nothing, also with an edge close to the frame', () => {
        const close: CropDraft = { frame: start.frame, crop: { l: 0.01, t: 0.02, r: -0.01, b: 0.3 } };
        const { change, result } = zoom(close, NONE, 'se', [0, 0], false, 8);
        expect(change).toEqual({ kind: 'photo', dx: 0, dy: 0, scale: 1 });
        expect(result).toEqual(close);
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
