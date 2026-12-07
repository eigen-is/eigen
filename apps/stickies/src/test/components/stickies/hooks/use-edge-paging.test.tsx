// On a phone a card held at the board's edge pages it one column at a time, again for each further hold, and only
// while a drag is on: a finger anywhere else, or a finger after the drop, scrolls nothing.
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement, useRef, useState } = await import('react');
const { EDGE_HOLD_MS, useEdgePaging } = await import('../../../../components/stickies/hooks/use-edge-paging');

const WIDTH = 400;
let scrolls: number[] = [];

function Board({ active }: { active: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    useEdgePaging(ref, active);
    return createElement('div', {
        ref: (el: HTMLDivElement | null) => {
            ref.current = el;
            if (!el) return;
            Object.defineProperty(el, 'clientWidth', { value: WIDTH });
            el.getBoundingClientRect = () => new DOMRect(0, 0, WIDTH, 800);
            el.scrollBy = ((options: ScrollToOptions) => scrolls.push(options.left ?? 0)) as typeof el.scrollBy;
        },
    });
}

// The drop: the board's drag ends while the test holds the switch.
let setDragging: (active: boolean) => void = () => {};
function DraggingBoard() {
    const [active, setActive] = useState(true);
    setDragging = setActive;
    return createElement(Board, { active });
}

function moveTo(clientX: number) {
    window.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY: 300 }));
}

beforeEach(() => {
    scrolls = [];
    jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

test('a card held at the right edge pages one column right, and again after a further hold', async () => {
    await renderInDocument(createElement(Board, { active: true }));
    moveTo(WIDTH - 5);
    jest.advanceTimersByTime(EDGE_HOLD_MS - 1);
    expect(scrolls).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(scrolls).toEqual([WIDTH]);
    jest.advanceTimersByTime(EDGE_HOLD_MS);
    expect(scrolls).toEqual([WIDTH, WIDTH]);
});

test('the left edge pages left, and leaving the edge before the hold ends pages nothing', async () => {
    await renderInDocument(createElement(Board, { active: true }));
    moveTo(5);
    jest.advanceTimersByTime(EDGE_HOLD_MS / 2);
    moveTo(WIDTH / 2);
    jest.advanceTimersByTime(EDGE_HOLD_MS * 2);
    expect(scrolls).toEqual([]);
    moveTo(5);
    jest.advanceTimersByTime(EDGE_HOLD_MS);
    expect(scrolls).toEqual([-WIDTH]);
});

test('no drag, or a drop while the card waits at the edge, pages nothing', async () => {
    const idle = await renderInDocument(createElement(Board, { active: false }));
    moveTo(WIDTH - 5);
    jest.advanceTimersByTime(EDGE_HOLD_MS * 2);
    expect(scrolls).toEqual([]);
    await idle.unmount();

    await renderInDocument(createElement(DraggingBoard));
    moveTo(WIDTH - 5);
    await act(async () => setDragging(false));
    jest.advanceTimersByTime(EDGE_HOLD_MS * 2);
    expect(scrolls).toEqual([]);
});
