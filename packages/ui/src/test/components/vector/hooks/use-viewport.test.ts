import { describe, expect, test } from 'bun:test';
import { fitFrameViewport } from '@workspace/lib/vector';
import { installHappyDom } from '../../../happy-dom';

// One callback list: a test resizes the container by re-stubbing its rect and firing them, which is
// exactly what the browser does.
const resizeCallbacks: (() => void)[] = [];
installHappyDom({ onResizeObserver: (callback) => resizeCallbacks.push(callback) });

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { useViewport } = await import('../../../../components/vector/hooks/use-viewport');

type Viewport = ReturnType<typeof useViewport>;
type Options = NonNullable<Parameters<typeof useViewport>[0]>;
type WheelInput = { deltaX?: number; deltaY?: number; ctrlKey?: boolean; clientX?: number; clientY?: number };
const FRAME = { width: 1920, height: 1080 };
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function Harness({ options, onRender }: { options: Options; onRender: (v: Viewport) => void }) {
    const viewport = useViewport(options);
    onRender(viewport);
    return createElement('div', { ref: viewport.containerRef }, createElement('div', { ref: viewport.sceneRef }));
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
        },
        scene: () => {
            const scene = el.firstElementChild;
            if (!(scene instanceof HTMLElement)) throw new Error('harness did not render its scene');
            return scene;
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

    // A pan moves one cached bitmap, but a zoom must paint the scene again or it blurs.
    test('the scene is a composited layer only while a pan holds the zoom', async () => {
        const h = mount({ mode: 'infinite' }, { width: 1600, height: 1000 });
        expect(h.scene().style.willChange).toBe('');

        h.wheel({ deltaY: 200 });
        await nextFrame();
        expect(h.scene().style.willChange).toBe('transform');

        h.wheel({ deltaY: -200, ctrlKey: true, clientX: 800, clientY: 500 });
        await nextFrame();
        expect(h.scene().style.willChange).toBe('');

        await act(() => Bun.sleep(200));
        h.wheel({ deltaY: 200 });
        await nextFrame();
        expect(h.scene().style.willChange).toBe('transform');

        await act(() => Bun.sleep(200));
        expect(h.scene().style.willChange).toBe('');
        h.unmount();
    });
});
