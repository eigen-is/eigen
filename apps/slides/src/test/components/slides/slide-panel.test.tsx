import { describe, expect, test } from 'bun:test';
import type { VectorFrame } from '@workspace/lib/vector';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const { useContextMenu } = await import('@workspace/ui/components/context-menu');
const { SlidePanel } = await import('../../../components/slides/slide-panel');

const deck = (height: number): VectorFrame[] =>
    ['f1', 'f2'].map((id, i) => ({ id, index: `a${i}`, name: '', width: 1920, height, background: '', notes: '' }));

// The editor owns the drag id and the slide menu, which a reader doesn't get; this harness owns them the same way, so
// the overlay mounts on a real drag.
function Rail({ frames, canEdit = true }: { frames: VectorFrame[]; canEdit?: boolean }) {
    const [dragActiveId, setDragActiveId] = useState<string | null>(null);
    const slideMenu = useContextMenu<string>();
    return createElement(SlidePanel, {
        frames,
        slideMenu: canEdit ? slideMenu : undefined,
        elements: [],
        activeFrameId: 'f1',
        onSelectFrame: () => {},
        onDragStart: (event) => setDragActiveId(String(event.active.id)),
        onDragEnd: () => setDragActiveId(null),
        dragActiveId,
    });
}

function pointer(type: string, target: EventTarget, clientY: number) {
    const event = new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, button: 0 });
    // happy-dom's PointerEvent drops the coordinates of its init dict; the sensor measures the drag from them.
    Object.defineProperties(event, { clientX: { value: 0 }, clientY: { value: clientY } });
    act(() => void target.dispatchEvent(event));
}

// The overlay a drag picks up, shaped like the slide it carries, and its share of the card's column.
function dragOverlay(height: number, canEdit = true): { ratio: string; width: string } {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(createElement(Rail, { frames: deck(height), canEdit })));
    const slide = container.querySelector('[aria-roledescription="sortable"]');
    if (!slide) throw new Error('the rail rendered no sortable slide');
    pointer('pointerdown', slide, 10);
    pointer('pointermove', document, 40);
    const overlay = container.querySelector<HTMLElement>('.border-primary');
    const ratio = (overlay?.style.aspectRatio ?? '').replaceAll(' ', '');
    const width = overlay?.style.width ?? '';
    pointer('pointerup', document, 40);
    act(() => root.unmount());
    container.remove();
    return { ratio, width };
}

describe('SlidePanel drag overlay', () => {
    test.each([1080, 1440, 2715.42])('a 1920 by %s slide drags as a card of that shape', (height) => {
        expect(dragOverlay(height).ratio).toBe(`1920/${height}`);
    });

    test('a tall slide drags as a card no taller than a square one', () => {
        expect(dragOverlay(1080).width).toBe('100%');
        expect(dragOverlay(7680).width).toBe('25%');
    });
});

test("a reader's rail picks up no slide, so their deck keeps its order", () => {
    expect(dragOverlay(1080, false).ratio).toBe('');
});
