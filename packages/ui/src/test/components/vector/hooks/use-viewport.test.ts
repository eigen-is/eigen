import { describe, expect, test } from 'bun:test';
import { fitFrameViewport } from '@workspace/lib/vector';
import { installHappyDom } from '../../../happy-dom';

// One callback list: a test resizes the container by re-stubbing its rect and firing them, which is
// exactly what the browser does.
const resizeCallbacks: (() => void)[] = [];
installHappyDom({ onResizeObserver: (callback) => resizeCallbacks.push(callback) });

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { CollabPointer } = await import('../../../../components/collab/collab-pointer');
const { useViewport } = await import('../../../../components/vector/hooks/use-viewport');

type Viewport = ReturnType<typeof useViewport>;
type Options = NonNullable<Parameters<typeof useViewport>[0]>;
type WheelInput = { deltaX?: number; deltaY?: number; ctrlKey?: boolean; clientX?: number; clientY?: number };
const FRAME = { width: 1920, height: 1080 };

function Harness({ options, onRender }: { options: Options; onRender: (v: Viewport) => void }) {
    const viewport = useViewport(options);
    onRender(viewport);
    const pointer = createElement(CollabPointer, { color: '#112233', name: 'Anna' });
    const chrome = createElement('div', { ref: viewport.chromeRef }, pointer);
    const zoomText = createElement('span', { ref: viewport.zoomTextRef });
    return createElement('div', { ref: viewport.containerRef }, chrome, zoomText);
}

function mount(options: Options, size: { width: number; height: number }) {
    let latest: Viewport | null = null;
    const container = document.createElement('div');
    const root = createRoot(container);
    act(() => root.render(createElement(Harness, { options, onRender: (v) => (latest = v) })));
    const el = container.firstElementChild;
    if (!el) throw new Error('harness did not render its container');
    const rect = { ...size };
    el.getBoundingClientRect = () => new DOMRect(0, 0, rect.width, rect.height);
    const resize = (next: { width: number; height: number }) => {
        Object.assign(rect, next);
        act(() => {
            for (const callback of resizeCallbacks) callback();
        });
    };
    resize(size); // the first measure: the harness rendered before the rect stub existed
    return {
        get state() {
            if (!latest) throw new Error('hook has not rendered');
            return latest;
        },
        el,
        resize,
        rerender: (next: Options) =>
            act(() => root.render(createElement(Harness, { options: next, onRender: (v) => (latest = v) }))),
        wheel: ({ deltaX = 0, deltaY = 0, ctrlKey = false, clientX = 0, clientY = 0 }: WheelInput) => {
            const event = new WheelEvent('wheel', { deltaX, deltaY, cancelable: true });
            // happy-dom's WheelEvent drops the modifier and pointer fields of its init dict; the handler
            // reads ctrl (zoom vs pan) and the cursor as the zoom anchor.
            Object.defineProperties(event, {
                ctrlKey: { value: ctrlKey },
                clientX: { value: clientX },
                clientY: { value: clientY },
            });
            act(() => void el.dispatchEvent(event));
            return event;
        },
        unmount: () => act(() => root.unmount()),
    };
}

describe('useViewport in frame mode', () => {
    const options: Options = { mode: 'frame', frame: FRAME, resetKey: 'f1' };

    test('opens fitted and re-fits when the container resizes', () => {
        const h = mount(options, { width: 1600, height: 1000 });
        expect(h.state.viewportRef.current).toEqual(fitFrameViewport({ width: 1600, height: 1000 }, FRAME));
        h.resize({ width: 1200, height: 700 });
        expect(h.state.viewportRef.current).toEqual(fitFrameViewport({ width: 1200, height: 700 }, FRAME));
        h.unmount();
    });

    test('a ctrl-wheel zoom, a wheel pan and a pinch all leave the viewport untouched', () => {
        const h = mount(options, { width: 1600, height: 1000 });
        const fitted = { ...h.state.viewportRef.current };

        h.wheel({ deltaY: -200, ctrlKey: true, clientX: 800, clientY: 500 });
        expect(h.state.viewportRef.current).toEqual(fitted);

        h.wheel({ deltaY: 200, deltaX: 120 });
        expect(h.state.viewportRef.current).toEqual(fitted);

        act(() => h.state.pinch(2, 800, 500, 40, 25));
        expect(h.state.viewportRef.current).toEqual(fitted);

        act(() => h.state.panBy(120, 90));
        expect(h.state.viewportRef.current).toEqual(fitted);

        // The zoom pill is hidden in frame mode; its action re-fits rather than jumping to 100%.
        act(() => h.state.resetZoom());
        expect(h.state.viewportRef.current).toEqual(fitted);

        // A ⌘F reveal settles back to the fit: the whole page is already on screen.
        act(() => h.state.centerOn(1800, 1000));
        expect(h.state.viewportRef.current).toEqual(fitted);
        h.unmount();
    });

    // A size change, from this tab or a peer's, arrives as the same frame with a new extent. Kept at the
    // old fit, a 16:9 → 4:3 switch in a short window would cut off the slide's new bottom quarter.
    test('re-fits when the frame changes size, though the frame stays the same', () => {
        const fourThree = { width: 1920, height: 1440 };
        const h = mount(options, { width: 1600, height: 1000 });
        h.rerender({ ...options, frame: fourThree });
        expect(h.state.viewportRef.current).toEqual(fitFrameViewport({ width: 1600, height: 1000 }, fourThree));
        h.rerender(options);
        expect(h.state.viewportRef.current).toEqual(fitFrameViewport({ width: 1600, height: 1000 }, FRAME));
        h.unmount();
    });

    // A deck whose frames have not loaded yet is still a bounded page, and its zoom pill is already
    // hidden. Without the extent there is nothing to clamp against, so the lock would silently become
    // a free canvas the user can zoom with no way back.
    test('with no frame extent yet, it is frozen rather than free', () => {
        const h = mount({ mode: 'frame', resetKey: 'f1' }, { width: 1600, height: 1000 });
        const opened = { ...h.state.viewportRef.current };

        h.wheel({ deltaY: -200, ctrlKey: true, clientX: 800, clientY: 500 });
        expect(h.state.viewportRef.current).toEqual(opened);

        h.wheel({ deltaY: 200, deltaX: 120 });
        expect(h.state.viewportRef.current).toEqual(opened);

        act(() => h.state.panBy(120, 90));
        expect(h.state.viewportRef.current).toEqual(opened);
        h.unmount();
    });
});

describe('useViewport on the infinite canvas', () => {
    test('a pinch while the canvas is frozen moves nothing, and never zooms the browser page', () => {
        const h = mount({}, { width: 1600, height: 1000 });
        const before = { ...h.state.viewportRef.current };
        h.state.frozenRef.current = true;
        const event = h.wheel({ deltaY: -200, ctrlKey: true, clientX: 800, clientY: 500 });
        expect(event.defaultPrevented).toBe(true);
        expect(h.state.viewportRef.current).toEqual(before);
        h.unmount();
    });

    test('still zooms on ctrl-wheel and pans on a plain wheel', () => {
        const h = mount({ mode: 'infinite' }, { width: 1600, height: 1000 });
        const opened = { ...h.state.viewportRef.current };
        expect(opened.zoom).toBe(1);

        h.wheel({ deltaY: -200, ctrlKey: true, clientX: 800, clientY: 500 });
        expect(h.state.viewportRef.current.zoom).toBeGreaterThan(opened.zoom);

        const zoomed = { ...h.state.viewportRef.current };
        h.wheel({ deltaY: 200 });
        expect(h.state.viewportRef.current.scrollY).toBeLessThan(zoomed.scrollY);
        expect(h.state.viewportRef.current.zoom).toBe(zoomed.zoom);
        h.unmount();
    });

    test("a peer's arrow keeps its size in every frame of a zoom, and once it rests", async () => {
        const h = mount({}, { width: 1600, height: 1000 });
        const chrome = h.el.firstElementChild;
        const arrow = chrome?.firstElementChild;
        if (!(chrome instanceof HTMLElement) || !(arrow instanceof HTMLElement)) throw new Error('no arrow');
        const layerScale = () => Number(chrome.style.transform.match(/scale\((.+)\)/)?.[1] ?? 1);
        const arrowScale = () => {
            const [, name = ''] = arrow.style.scale.match(/^var\((--[\w-]+)/) ?? [];
            return Number(chrome.style.getPropertyValue(name));
        };
        for (const deltaY of [-10, -10, 10, 10, 10]) {
            h.wheel({ deltaY, ctrlKey: true, clientX: 800, clientY: 500 });
            await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
            expect(layerScale()).toBeCloseTo(h.state.viewportRef.current.zoom, 9);
            expect(layerScale() * arrowScale()).toBeCloseTo(1, 9);
        }
        // Another render lays the chrome out at the live zoom, as the end of the gesture does.
        act(() => h.state.centerOn(0, 0));
        expect([layerScale(), arrowScale()]).toEqual([1, 1]);
        h.unmount();
    });

    test('the zoom percentage follows a zoom in its next frame, before the zoom is published', async () => {
        const h = mount({}, { width: 1600, height: 1000 });
        const readout = h.el.querySelector('span:last-child');
        expect(readout?.textContent).toBe('100%');
        h.wheel({ deltaY: -10, ctrlKey: true, clientX: 800, clientY: 500 });
        await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
        expect([readout?.textContent, h.state.zoom]).toEqual(['110%', 1]);
        act(() => h.state.resetZoom());
        expect(readout?.textContent).toBe('100%');
        h.unmount();
    });

    test('show goes to the viewport it is given, and extent is the size the canvas has now', () => {
        const h = mount({}, { width: 1600, height: 1000 });
        expect(h.state.extent()).toEqual({ width: 1600, height: 1000 });
        h.resize({ width: 800, height: 600 });
        expect(h.state.extent()).toEqual({ width: 800, height: 600 });

        const theirs = { zoom: 2, scrollX: -30, scrollY: 40 };
        act(() => h.state.show(theirs));
        expect(h.state.viewportRef.current).toEqual(theirs);
        h.unmount();
    });

    test('centerOn brings a scene point to the container center at the current zoom', () => {
        const h = mount({ mode: 'infinite' }, { width: 1600, height: 1000 });
        act(() => h.state.centerOn(300, -200));
        expect(h.state.viewportRef.current).toEqual({ zoom: 1, scrollX: 500, scrollY: 700 });

        h.wheel({ deltaY: -200, ctrlKey: true, clientX: 800, clientY: 500 });
        const { zoom } = h.state.viewportRef.current;
        act(() => h.state.centerOn(300, -200));
        expect(h.state.viewportRef.current).toEqual({ zoom, scrollX: 800 / zoom - 300, scrollY: 500 / zoom + 200 });
        h.unmount();
    });

    test('centerOn with a right inset centers the point in the room left of it, even one already in view', () => {
        const h = mount({ mode: 'infinite' }, { width: 1600, height: 1000 });
        // The room is 1536 wide, so its center is at 768, where the origin sat at 800.
        act(() => h.state.centerOn(0, 0, 64));
        expect(h.state.viewportRef.current).toEqual({ zoom: 1, scrollX: 768, scrollY: 500 });

        h.wheel({ deltaY: -200, ctrlKey: true, clientX: 800, clientY: 500 });
        const { zoom } = h.state.viewportRef.current;
        act(() => h.state.centerOn(300, -200, 64));
        expect(h.state.viewportRef.current).toEqual({ zoom, scrollX: 768 / zoom - 300, scrollY: 500 / zoom + 200 });
        h.unmount();
    });
});
