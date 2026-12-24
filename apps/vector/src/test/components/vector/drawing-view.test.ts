// What one window of a drawing reads, a window of another size shows whole, and what another client sends counts only
// when it is right.

import { describe, expect, test } from 'bun:test';
import type { CanvasViewport, Extent } from '@workspace/lib/vector';
import type { CanvasHandle } from '@workspace/ui/components/vector';
import { drawingView } from '../../../components/vector/drawing-view';

function canvas(extent: Extent, viewport: CanvasViewport = { zoom: 1, scrollX: 0, scrollY: 0 }) {
    const nothing = () => {};
    const handle: CanvasHandle = {
        liveViewport: () => ({ viewport, extent }),
        showViewport: (next) => {
            viewport = next;
        },
        insertFiles: nothing,
        insertDrivePaths: async () => {},
        insertChart: nothing,
        centerOn: nothing,
        downloadDrawing: nothing,
        cut: nothing,
        copy: nothing,
        paste: nothing,
        selectAll: nothing,
        duplicate: nothing,
        delete: nothing,
    };
    const view = drawingView({ current: handle });
    const toScreen = (x: number, y: number) => ({
        x: (x + viewport.scrollX) * viewport.zoom,
        y: (y + viewport.scrollY) * viewport.zoom,
    });
    return { view, toScreen, viewport: () => viewport };
}

const ANNA = canvas({ width: 1_440, height: 900 }, { zoom: 2, scrollX: -1_000, scrollY: 300 });

// As it comes in over the wire.
const sent = () => JSON.parse(JSON.stringify({ view: ANNA.view.read('mouse') }));

function follow({ view }: ReturnType<typeof canvas>, state = sent()) {
    const parsed = view.parse(state);
    const place = parsed && view.resolve(parsed);
    if (place) view.show(place);
    return place;
}

describe('drawingView', () => {
    test('a window of the same size shows exactly the same', () => {
        const tom = canvas({ width: 1_440, height: 900 });
        follow(tom);
        expect(tom.toScreen(1_000, -300)).toEqual({ x: 0, y: 0 });
        expect(tom.viewport().zoom).toBe(2);
    });

    test('a smaller window shows the whole box, and stands still at what it shows', () => {
        const tom = canvas({ width: 390, height: 700 });
        const place = follow(tom);
        const start = tom.toScreen(1_000, -300);
        const end = tom.toScreen(1_720, 150);
        expect(start.x).toBeCloseTo(0, 6);
        expect(end.x).toBeCloseTo(390, 6);
        expect(start.y + end.y).toBeCloseTo(700, 6);
        const { at } = tom.view.current();
        for (const key of ['zoom', 'x', 'y']) expect(at[key]).toBeCloseTo(place?.at[key] ?? Number.NaN, 3);
    });

    test('a zoom about the middle is near, and a pan is as far as it moves', () => {
        const { view } = canvas({ width: 1_000, height: 1_000 });
        const at = (zoom: number, scrollX: number, scrollY: number) => {
            const tom = canvas({ width: 1_000, height: 1_000 }, { zoom, scrollX, scrollY });
            return tom.view.current().at;
        };
        expect(view.distance?.(at(1, 500, 500), at(2, 250, 250))).toBeCloseTo(0, 6);
        expect(view.distance?.(at(2, 250, 250), at(2, 250, 1_250))).toBeCloseTo(2_000, 6);
    });

    test('a canvas without a size sends nothing and goes nowhere', () => {
        const hidden = canvas({ width: 0, height: 0 });
        expect(hidden.view.read('mouse')).toBeNull();
        expect(follow(hidden)).toBeNull();
    });

    test.each([
        ['no view', {}],
        ['a view of another shape', { view: ['x'] }],
        ['a number that is missing', { view: { x: 0, y: 0, width: 10, zoom: 1 } }],
        ['a number that is text', { view: { x: '0', y: 0, width: 10, height: 10, zoom: 1 } }],
        ['a number that is not finite', { view: { x: 0, y: 0, width: Number.NaN, height: 10, zoom: 1 } }],
    ])('%s is no view', (_, state) => {
        expect(ANNA.view.parse(state)).toBeNull();
    });
});
