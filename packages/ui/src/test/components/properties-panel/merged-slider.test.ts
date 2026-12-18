// A merged slider holds one undo gesture over a drag, an arrow press or a number typed in its field, and releases it when
// the edit ends, also when an unmount cuts it short.
import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { holdCapture } = await import('../../../components/properties-panel/property-gesture');
const { MergedSlider } = await import('../../../components/properties-panel/merged-slider');
const { PropertyGestureContext } = await import('../../../components/properties-panel/property-gesture');

// A slider under a host that counts the gestures it opens over an undo stack.
function renderSlider(value: number) {
    const undoManager = new Y.UndoManager(new Y.Doc().getMap('elements'));
    const host = { undoManager, idleTimeout: undoManager.captureTimeout, gestures: 0 };
    const beginGesture = () => {
        host.gestures += 1;
        return holdCapture(undoManager);
    };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const slider = createElement(MergedSlider, {
        value,
        onChange: () => {},
        min: 0,
        max: 100,
        'aria-label': 'Opacity',
    });
    act(() => root.render(createElement(PropertyGestureContext.Provider, { value: beginGesture }, slider)));
    return { host, container, unmount: () => act(() => root.unmount()) };
}

// Escape mid-drag deselects and unmounts the panel section, and so does a peer deleting the element.
// The hold must not outlive the component: an unreleased one leaves captureTimeout at Infinity, and
// every later edit in the session then merges into one undo step.
test('a drag cut short by unmount still releases the capture hold', () => {
    const { host, container, unmount } = renderSlider(50);
    const track = container.querySelector('[data-slot="slider-track"]');
    if (!track) throw new Error('slider did not render its track');
    // happy-dom lays nothing out, so a press anywhere on the track means the minimum.
    act(() => {
        track.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, bubbles: true }));
    });
    expect(host.undoManager.captureTimeout).toBe(Number.POSITIVE_INFINITY);

    unmount();
    expect(host.undoManager.captureTimeout).toBe(host.idleTimeout);
});

test('each arrow press is an undo gesture of its own, and leaves no hold open', () => {
    const { host, container, unmount } = renderSlider(50);
    const thumb = container.querySelector('[role="slider"]');
    if (!thumb) throw new Error('slider did not render its thumb');
    for (const gestures of [1, 2]) {
        act(() => {
            thumb.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        });
        expect(host.gestures).toBe(gestures);
        expect(host.undoManager.captureTimeout).toBe(host.idleTimeout);
    }
    unmount();
});

// Typing an exact number is one edit, not one per digit: without a held gesture, "100" seals three
// undo steps (1, 10, 100) and ⌘Z walks back through the digits.
test('typing in the number field holds ONE undo gesture until the field is left', async () => {
    const { host, container, unmount } = renderSlider(0);
    const field = container.querySelector<HTMLInputElement>('input[type="number"]');
    if (!field) throw new Error('the slider did not render its number field');
    for (const typed of ['1', '10', '100']) await type(field, typed);
    expect(host.gestures).toBe(1);
    expect(host.undoManager.captureTimeout).toBe(Number.POSITIVE_INFINITY);

    act(() => {
        field.dispatchEvent(new Event('focusout', { bubbles: true }));
    });
    expect(host.undoManager.captureTimeout).toBe(host.idleTimeout);
    unmount();
});
