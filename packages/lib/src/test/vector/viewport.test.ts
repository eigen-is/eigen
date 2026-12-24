import { describe, expect, test } from 'bun:test';
import {
    chromeTransform,
    clampFrameViewport,
    FRAME_CARD_RADIUS,
    fitBoxViewport,
    fitFrameViewport,
    frameClipRadius,
    groupTransform,
    MAX_ZOOM,
    MIN_ZOOM,
    POINTER_PX,
    sceneTransform,
    scrollToShow,
} from '../../vector/viewport';

const FRAME = { width: 1920, height: 1080 };

// fitFrameViewport's own default padding, stated here rather than imported: the constant is the
// module's business, and a test that reads it back proves nothing about the framing.
const FRAME_FIT_PADDING = 24;

describe('fitFrameViewport', () => {
    test('letterboxes a wide container: the height is the binding constraint', () => {
        const v = fitFrameViewport({ width: 4000, height: 1000 }, FRAME);
        expect(v.zoom).toBeCloseTo((1000 - FRAME_FIT_PADDING * 2) / 1080, 10);
        // Centered: equal slack on both sides in SCENE units.
        expect(v.scrollX).toBeCloseTo((4000 / v.zoom - FRAME.width) / 2, 6);
        expect(v.scrollY).toBeCloseTo((1000 / v.zoom - FRAME.height) / 2, 6);
    });

    test('letterboxes a tall container: the width is the binding constraint', () => {
        const v = fitFrameViewport({ width: 800, height: 4000 }, FRAME);
        expect(v.zoom).toBeCloseTo((800 - FRAME_FIT_PADDING * 2) / 1920, 10);
    });

    test('honours a padding override: zero padding fills the binding axis exactly', () => {
        expect(fitFrameViewport({ width: 4000, height: 1000 }, FRAME, 0).zoom).toBeCloseTo(1000 / 1080, 10);
    });

    test('a degenerate container never produces a zero or negative zoom', () => {
        expect(fitFrameViewport({ width: 0, height: 0 }, FRAME).zoom).toBeGreaterThan(0);
    });
});

describe('fitBoxViewport, the view a follower gets', () => {
    // What someone sees on a screen of 1000 by 500 at zoom 2.
    const VIEW = { x: 100, y: -50, width: 500, height: 250 };

    test('a screen of the same size shows exactly the same', () => {
        expect(fitBoxViewport({ width: 1000, height: 500 }, VIEW, 2)).toEqual({ zoom: 2, scrollX: -100, scrollY: 50 });
    });

    test('a smaller screen shows the whole box, centered', () => {
        const v = fitBoxViewport({ width: 400, height: 800 }, VIEW, 2);
        expect(v.zoom).toBe(0.8);
        expect((VIEW.x + v.scrollX) * v.zoom).toBeCloseTo(0, 9);
        expect((VIEW.y + VIEW.height / 2 + v.scrollY) * v.zoom).toBeCloseTo(400, 9);
    });

    test('a bigger screen is never zoomed in more than they are', () => {
        const v = fitBoxViewport({ width: 4000, height: 3000 }, VIEW, 2);
        expect(v.zoom).toBe(2);
        expect((VIEW.x + VIEW.width / 2 + v.scrollX) * v.zoom).toBeCloseTo(2000, 9);
    });

    test('a box no screen can show whole stays within the zooms the canvas has', () => {
        expect(fitBoxViewport({ width: 400, height: 400 }, { ...VIEW, width: 1e7 }, 1).zoom).toBe(MIN_ZOOM);
        expect(fitBoxViewport({ width: 400, height: 400 }, { ...VIEW, width: 1e-7, height: 1e-7 }, 1e9).zoom).toBe(
            MAX_ZOOM,
        );
    });
});

describe('scrollToShow, what a follower keeps in view', () => {
    // A window of 500 px whose view starts at 100, and a spot with 50 px of its cell or card on both sides.
    test.each([
        ['stays for a spot that shows, whatever of the thing around it is cut off', 590, 100],
        ['stays for one on its very end, though that was rounded on the way', 600.4, 100],
        ['scrolls just far enough for one past the end', 700, 250],
        ['goes back to the start of the thing around one before it', 90, 40],
    ])('%s', (_, at, expected) => {
        expect(scrollToShow(100, 500, at, at - 50, at + 50)).toBe(expected);
    });

    test('shows the start of a thing that is bigger than the window', () => {
        expect(scrollToShow(100, 500, 700, 690, 2_000)).toBe(690);
    });

    test('of a mouse shows the arrow and the name', () => {
        expect(scrollToShow(100, 500, 700)).toBe(700 + POINTER_PX - 500);
    });
});

describe('re-fitting on a container resize', () => {
    // The deck canvas holds no zoom of its own: every resize re-fits, so the page is always the
    // largest one the new container can show with padding, and always centered in it.
    const fitsExactly = (container: { width: number; height: number }) => {
        const v = fitFrameViewport(container, FRAME);
        const shown = { width: FRAME.width * v.zoom, height: FRAME.height * v.zoom };
        expect(shown.width).toBeLessThanOrEqual(container.width - FRAME_FIT_PADDING * 2 + 1e-9);
        expect(shown.height).toBeLessThanOrEqual(container.height - FRAME_FIT_PADDING * 2 + 1e-9);
        // One axis is binding: the page touches the padding on it.
        const slackX = container.width - FRAME_FIT_PADDING * 2 - shown.width;
        const slackY = container.height - FRAME_FIT_PADDING * 2 - shown.height;
        expect(Math.min(slackX, slackY)).toBeCloseTo(0, 9);
        // Centered on both axes.
        expect((v.scrollX + FRAME.width / 2) * v.zoom).toBeCloseTo(container.width / 2, 6);
        expect((v.scrollY + FRAME.height / 2) * v.zoom).toBeCloseTo(container.height / 2, 6);
        return v;
    };

    test('a shrunk container re-fits to a smaller zoom, still centred', () => {
        const big = fitsExactly({ width: 1600, height: 1000 });
        const small = fitsExactly({ width: 1200, height: 700 });
        expect(small.zoom).toBeLessThan(big.zoom);
    });

    test('the fit depends only on the container, not on the viewport it replaces', () => {
        expect(fitFrameViewport({ width: 1200, height: 700 }, FRAME)).toEqual(
            fitFrameViewport({ width: 1200, height: 700 }, FRAME),
        );
    });
});

describe('frameClipRadius', () => {
    test('holds the card corner at a constant SCREEN radius inside the scaled scene layer', () => {
        expect(frameClipRadius(0.5) * 0.5).toBeCloseTo(FRAME_CARD_RADIUS, 9);
        expect(frameClipRadius(2) * 2).toBeCloseTo(FRAME_CARD_RADIUS, 9);
    });

    test('is the plain screen radius at zoom 1', () => {
        expect(frameClipRadius(1)).toBe(FRAME_CARD_RADIUS);
    });
});

describe('clampFrameViewport', () => {
    test('centres the frame on an axis where it fits entirely', () => {
        const v = clampFrameViewport({ zoom: 0.25, scrollX: 999, scrollY: -999 }, { width: 1000, height: 1000 }, FRAME);
        expect(v.scrollX).toBeCloseTo((1000 / 0.25 - 1920) / 2, 6);
        expect(v.scrollY).toBeCloseTo((1000 / 0.25 - 1080) / 2, 6);
    });

    test('clamps so a zoomed-in frame cannot be panned off the viewport', () => {
        const container = { width: 960, height: 540 };
        // zoom 1 ⇒ half the frame is visible on each axis.
        expect(clampFrameViewport({ zoom: 1, scrollX: 500, scrollY: 0 }, container, FRAME).scrollX).toBe(0);
        expect(clampFrameViewport({ zoom: 1, scrollX: -5000, scrollY: 0 }, container, FRAME).scrollX).toBe(960 - 1920);
        expect(clampFrameViewport({ zoom: 1, scrollX: -100, scrollY: 0 }, container, FRAME).scrollX).toBe(-100);
    });

    test('leaves the zoom alone', () => {
        expect(clampFrameViewport({ zoom: 3, scrollX: 0, scrollY: 0 }, { width: 100, height: 100 }, FRAME).zoom).toBe(
            3,
        );
    });

    test('a fitted viewport is already clamped (clamping is idempotent)', () => {
        const container = { width: 1600, height: 900 };
        const fitted = fitFrameViewport(container, FRAME);
        expect(clampFrameViewport(fitted, container, FRAME)).toEqual(fitted);
    });
});

describe('sceneTransform / groupTransform', () => {
    test('map a scene point the same way in both syntaxes', () => {
        const v = { zoom: 2, scrollX: 30, scrollY: -10 };
        expect(sceneTransform(v)).toBe('translate(60px, -20px) scale(2)');
        expect(groupTransform(v)).toBe('translate(60 -20) scale(2)');
    });
});

describe('chromeTransform', () => {
    const rendered = { zoom: 2, scrollX: 30, scrollY: -10 };
    // Where boxToStyle puts a scene box: (scene + scroll) * zoom.
    const px = (v: typeof rendered, x: number) => (x + v.scrollX) * v.zoom;
    // What the correction does to that px position: translate(d) scale(s) about origin 0 0.
    const applied = (t: string, left: number) => {
        const [, dx, s] = t.match(/translate\((-?[\d.]+)px, (?:-?[\d.]+)px\) scale\((-?[\d.]+)\)/) ?? [];
        return Number(s) * left + Number(dx);
    };

    test('is empty while the live viewport still matches the rendered one', () => {
        expect(chromeTransform(rendered, { ...rendered })).toBe('');
    });

    test('a pan lands the rendered chrome on the live position, at scale 1', () => {
        const live = { ...rendered, scrollX: 55, scrollY: 4 };
        const t = chromeTransform(rendered, live);
        expect(t).toContain('scale(1)');
        expect(applied(t, px(rendered, 100))).toBeCloseTo(px(live, 100), 9);
    });

    test('a zoom lands it too, scaling the chrome with the scene', () => {
        const live = { zoom: 3.5, scrollX: 12, scrollY: 40 };
        const t = chromeTransform(rendered, live);
        expect(applied(t, px(rendered, 100))).toBeCloseTo(px(live, 100), 9);
        expect(applied(t, px(rendered, -250))).toBeCloseTo(px(live, -250), 9);
    });
});
