import { describe, expect, test } from 'bun:test';
import type { VectorFrame } from '../../vector/frames';
import {
    canvasPtToPx,
    canvasPxToPt,
    elementsInFrame,
    FRAME_FIELDS,
    framesFrom,
    nearestFrameId,
    pointInFrame,
    slideExtent,
    slideFontSize,
    slidePtToPx,
    slidePxToPt,
    snapSlideFontSize,
} from '../../vector/frames';
import { SLIDES_STYLE_DEFAULTS, VECTOR_STYLE_DEFAULTS } from '../../vector/kinds';
import { DEFAULT_SCENE_META } from '../../vector/types';
import { shape } from './element-factories';

function frames(...ids: string[]): VectorFrame[] {
    return ids.map((id, i) => ({
        id,
        index: `a${i}`,
        name: '',
        ...slideExtent(DEFAULT_SCENE_META),
        background: '',
        notes: '',
    }));
}

describe('slideExtent', () => {
    test.each([
        ['a new deck', 960, 540, 1080],
        ["Google's 16:9", 720, 405, 1080],
        ['28 by 15.75 cm', 793.7007874015749, 446.4566929133859, 1080],
        ['a 4:3 deck', 720, 540, 1440],
        ['a page a hundredth of a px off', 960, 540.003, 1080.01],
        ['a portrait A4', 595.28, 841.89, 2715.41],
        ['the tallest page', 72, 4032, 107520],
        ['the widest page', 4032, 72, 34.29],
    ])('%s is 1920 px wide and as tall as its shape', (_name, slideWidth, slideHeight, height) => {
        expect(slideExtent({ slideWidth, slideHeight })).toEqual({ width: 1920, height });
    });
});

describe('canvasPxToPt', () => {
    // A drawing prints at CSS's 96 dpi, so that is the pt a canvas px crosses the clipboard as.
    test("a drawing's px is 3/4 pt, and back", () => {
        expect(canvasPxToPt(20, undefined)).toBe(15);
        expect(canvasPtToPx(15, undefined)).toBe(20);
        expect(canvasPtToPx(canvasPxToPt(48, undefined), undefined)).toBe(48);
    });

    // A deck crosses at its own width: 960 pt is 2 px a pt.
    test("a deck's px is its own pt, and back", () => {
        expect(canvasPxToPt(88, 960)).toBe(44);
        expect(canvasPtToPx(44, 960)).toBe(88);
        expect(canvasPxToPt(48, 720)).toBe(18);
    });
});

describe("a deck's pt", () => {
    // Google's 10 in deck is 8/3 px a pt; PowerPoint's 13.33 in widescreen 2.
    test('converts at the deck width, both ways', () => {
        expect(slidePtToPx(44, 960)).toBe(88);
        expect(slidePxToPt(88, 960)).toBe(44);
        expect(slidePxToPt(slidePtToPx(44, 720), 720)).toBe(44);
        expect(slidePxToPt(48, 720)).toBe(18);
    });

    // What the pptx reader computes for Google's 44 pt title: 44 × 12,700 EMU at 1920 / 9,144,000 px an EMU.
    test('shows a stored px on the half-point grid, in fonts.ts range', () => {
        expect(slideFontSize(117.33333333333334, 720)).toBe(44);
        expect(slideFontSize(117.4, 720)).toBe(44);
        expect(slideFontSize(29, 720)).toBe(11);
        expect(slideFontSize(28.1, 720)).toBe(10.5);
        expect(slideFontSize(0.01, 720)).toBe(1);
        expect(slideFontSize(1e6, 720)).toBe(400);
    });

    test("snaps an imported size to the deck's half points", () => {
        expect(snapSlideFontSize(117.33333333333334, 720)).toBe(slidePtToPx(44, 720));
        expect(snapSlideFontSize(88.4, 960)).toBe(88);
    });
});

describe('elementsInFrame', () => {
    test('selects exactly the elements homed to that frame', () => {
        const els = [
            shape({ id: 'a', type: 'rectangle', frameId: 'f1' }),
            shape({ id: 'b', type: 'rectangle', frameId: 'f2' }),
            shape({ id: 'c', type: 'rectangle' }),
        ];
        expect(elementsInFrame(els, 'f1').map((e) => e.id)).toEqual(['a']);
        expect(elementsInFrame(els, '').map((e) => e.id)).toEqual(['c']);
    });
});

describe('pointInFrame', () => {
    const [page] = frames('f1');

    test('the page and its edges are inside', () => {
        expect(pointInFrame({ x: 0, y: 0 }, page)).toBe(true);
        expect(pointInFrame({ x: 960, y: 540 }, page)).toBe(true);
        expect(pointInFrame({ x: page.width, y: page.height }, page)).toBe(true);
    });

    test('the letterbox backdrop around it is outside', () => {
        expect(pointInFrame({ x: -1, y: 540 }, page)).toBe(false);
        expect(pointInFrame({ x: 960, y: -1 }, page)).toBe(false);
        expect(pointInFrame({ x: page.width + 1, y: 540 }, page)).toBe(false);
        expect(pointInFrame({ x: 960, y: page.height + 1 }, page)).toBe(false);
    });
});

test('FRAME_FIELDS is the stored key allow-list, and excludes the size the deck sets', () => {
    expect(FRAME_FIELDS).toEqual(['id', 'index', 'name', 'background', 'notes']);
});

describe('nearestFrameId', () => {
    test('keeps the active frame when it is still there', () => {
        expect(nearestFrameId(frames('a', 'b', 'c'), 'b', 1)).toBe('b');
    });

    test('a deleted frame hands over to the one that took its position', () => {
        // 'b' was at position 1; after its delete the deck is [a, c] and position 1 is 'c'.
        expect(nearestFrameId(frames('a', 'c'), 'b', 1)).toBe('c');
    });

    test('deleting the last frame steps BACK, not off the end', () => {
        expect(nearestFrameId(frames('a', 'b'), 'c', 2)).toBe('b');
    });

    test('an empty deck has no active frame', () => {
        expect(nearestFrameId([], 'a', 0)).toBe('');
    });

    test('no active frame yet activates the first', () => {
        expect(nearestFrameId(frames('a', 'b'), '', 0)).toBe('a');
    });
});

describe('framesFrom', () => {
    test('is the frame and everything after it, in order', () => {
        expect(framesFrom(frames('a', 'b', 'c'), 'b').map((f) => f.id)).toEqual(['b', 'c']);
    });

    test('an unknown frame selects nothing', () => {
        expect(framesFrom(frames('a', 'b'), 'zz')).toEqual([]);
    });
});

describe('style tables', () => {
    test('slides draws flat and solid in Inter; vector draws rough and hatched', () => {
        expect(SLIDES_STYLE_DEFAULTS.roughness).toBe(0);
        expect(SLIDES_STYLE_DEFAULTS.fontFamily).toBe('Inter');
        expect(VECTOR_STYLE_DEFAULTS.roughness).toBe(1);
        expect(VECTOR_STYLE_DEFAULTS.fontFamily).toBe('Excalifont');
    });

    test('both tables answer every StyleDefaults key', () => {
        expect(Object.keys(SLIDES_STYLE_DEFAULTS).sort()).toEqual(Object.keys(VECTOR_STYLE_DEFAULTS).sort());
    });
});
