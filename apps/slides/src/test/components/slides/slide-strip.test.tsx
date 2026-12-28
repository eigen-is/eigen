import { describe, expect, test } from 'bun:test';
import type { SlidePage, VectorFrame } from '@workspace/lib/vector';
import { DEFAULT_SCENE_META, slideExtent } from '@workspace/lib/vector';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SlideStrip } = await import('../../../components/slides/slide-panel');

const deck = (page: SlidePage): VectorFrame[] =>
    ['f1', 'f2'].map((id, i) => ({
        id,
        index: `a${i}`,
        name: '',
        ...slideExtent(page),
        background: '',
        notes: '',
    }));

// The editor owns the current slide; this harness owns it the same way, so a tap re-renders the strip.
function Strip({ page = DEFAULT_SCENE_META }: { page?: SlidePage }) {
    const [activeFrameId, setActiveFrameId] = useState('f1');
    return createElement(SlideStrip, {
        frames: deck(page),
        elements: [],
        activeFrameId,
        onSelectFrame: setActiveFrameId,
    });
}

// Its own file, not the rail's: dnd-kit swallows the first click for 50 ms after a drag ends, and the
// rail's drag tests would leave that guard on a shared document.
describe('SlideStrip', () => {
    test('tapping a slide in the phone strip makes it current', () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        act(() => root.render(createElement(Strip)));
        const slides = [...container.querySelectorAll('button')];
        expect(slides).toHaveLength(2);
        expect(slides[1].getAttribute('aria-current')).toBeNull();
        act(() => void slides[1].dispatchEvent(new MouseEvent('click', { bubbles: true })));
        expect(slides[1].getAttribute('aria-current')).toBe('true');
        expect(slides[0].getAttribute('aria-current')).toBeNull();
        act(() => root.unmount());
        container.remove();
    });

    test.each([
        ['4:3', 720, 540, '100%'],
        ['square', 540, 540, '75%'],
        ['1:4', 540, 2160, '18.75%'],
    ])('a %s slide is no taller than a 4:3 one, so the deck keeps its room', (_, slideWidth, slideHeight, width) => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        act(() => root.render(createElement(Strip, { page: { slideWidth, slideHeight } })));
        const page = container.querySelector<HTMLElement>('button [style*="aspect-ratio"]');
        expect(page?.parentElement?.style.width).toBe(width);
        act(() => root.unmount());
        container.remove();
    });
});
