import { describe, expect, test } from 'bun:test';
import type { SlidePage, VectorFrame } from '@workspace/lib/vector';
import { DEFAULT_SCENE_META, slideExtent } from '@workspace/lib/vector';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement, useState } = await import('react');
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
    test('tapping a slide in the phone strip makes it current', async () => {
        const { container } = await renderInDocument(createElement(Strip));
        const slides = [...container.querySelectorAll('button')];
        expect(slides).toHaveLength(2);
        expect(slides[1].getAttribute('aria-current')).toBeNull();
        await act(async () => slides[1].click());
        expect(slides[1].getAttribute('aria-current')).toBe('true');
        expect(slides[0].getAttribute('aria-current')).toBeNull();
    });

    test('a square slide is no taller than a 4:3 one, so the deck keeps its room', async () => {
        const { container } = await renderInDocument(
            createElement(Strip, { page: { slideWidth: 540, slideHeight: 540 } }),
        );
        const page = container.querySelector<HTMLElement>('button [style*="aspect-ratio"]');
        expect(page?.parentElement?.style.width).toBe('75%');
    });
});
