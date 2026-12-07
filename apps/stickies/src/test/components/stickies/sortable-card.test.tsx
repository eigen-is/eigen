// On touch a hold lifts a card for a drag, so its menu opens when the lifted card is let go where it was lifted, by a
// finger or a pencil. A lifted card moved away drops without a menu, a quick tap opens nothing, and Android's own
// long-press contextmenu on a lifted card opens nothing either. A right-click opens the menu. Real scrolling is proven
// in a browser.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { CommentCard } from '@workspace/lib/types/comments';
import { contextMenuEvent } from '@workspace/ui/test/context-menu-event';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

// The card reads who is signed in only to ring a card assigned to them.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useMyReference: () => undefined }));
const { act, createElement } = await import('react');
const { DndContext, TouchSensor, useSensor, useSensors } = await import('@dnd-kit/core');
const { SortableContext } = await import('@dnd-kit/sortable');
const { SortableCard } = await import('../../../components/stickies/sortable-card');

afterAll(() => mock.module('@workspace/lib/auth', () => realAuth));

const HOLD_MS = 50;
const card: CommentCard = { id: 'c1', chatName: 'chat-c1', title: 'Write the plan', description: '' };
const onContextMenu = mock((_e: React.MouseEvent, _card: CommentCard) => {});
let unmount = async () => {};
afterEach(async () => {
    await unmount();
    onContextMenu.mockClear();
});

function Board() {
    const sensors = useSensors(useSensor(TouchSensor, { activationConstraint: { delay: HOLD_MS, tolerance: 5 } }));
    const tile = createElement(SortableCard, { card, unread: false, onContextMenu });
    return createElement(DndContext, { sensors }, createElement(SortableContext, { items: [card.id], children: tile }));
}

async function renderCard() {
    const rendered = await renderInDocument(createElement(Board));
    unmount = rendered.unmount;
    const tile = rendered.container.querySelector('[data-search-anchor="card:c1"]');
    if (!(tile instanceof HTMLElement)) throw new Error('no card');
    return tile;
}

async function press(
    waitMs: number,
    release: { x: number; y: number },
    { pointerType = 'touch', whileHeld }: { pointerType?: string; whileHeld?: (tile: HTMLElement) => void } = {},
) {
    const tile = await renderCard();
    const at = { clientX: 10, clientY: 10 };
    await act(async () => {
        tile.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerType, bubbles: true }));
        tile.dispatchEvent(
            new TouchEvent('touchstart', {
                touches: [new Touch({ identifier: 1, target: tile, ...at })],
                bubbles: true,
            }),
        );
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, waitMs)));
    if (whileHeld) await act(async () => whileHeld(tile));
    const end = { clientX: release.x, clientY: release.y };
    await act(async () => {
        tile.dispatchEvent(new PointerEvent('pointerup', { ...end, pointerType, bubbles: true }));
        tile.dispatchEvent(new TouchEvent('touchend', { bubbles: true }));
    });
}

function menuPosition() {
    const [event, menuCard] = onContextMenu.mock.calls[0];
    return { card: menuCard, x: event.clientX, y: event.clientY };
}

test('a lifted card let go in place opens its menu at the finger', async () => {
    await press(HOLD_MS * 3, { x: 12, y: 11 });
    expect(onContextMenu).toHaveBeenCalledTimes(1);
    expect(menuPosition()).toEqual({ card, x: 12, y: 11 });
});

test('a card a pencil lifted and let go in place opens its menu', async () => {
    await press(HOLD_MS * 3, { x: 12, y: 11 }, { pointerType: 'pen' });
    expect(onContextMenu).toHaveBeenCalledTimes(1);
    expect(menuPosition()).toEqual({ card, x: 12, y: 11 });
});

test('a lifted card let go elsewhere opens no menu', async () => {
    await press(HOLD_MS * 3, { x: 10, y: 80 });
    expect(onContextMenu).not.toHaveBeenCalled();
});

// The board pages under a finger held at its edge, so the finger comes back to where it lifted the card while the
// card is in another column.
test('a lifted card that went away and came back opens no menu', async () => {
    await press(
        HOLD_MS * 3,
        { x: 10, y: 10 },
        {
            whileHeld: (tile) => {
                tile.dispatchEvent(
                    new PointerEvent('pointermove', { clientX: 380, clientY: 10, pointerType: 'touch', bubbles: true }),
                );
                tile.dispatchEvent(
                    new PointerEvent('pointermove', { clientX: 10, clientY: 10, pointerType: 'touch', bubbles: true }),
                );
            },
        },
    );
    expect(onContextMenu).not.toHaveBeenCalled();
});

test('a tap opens no menu', async () => {
    await press(0, { x: 10, y: 10 });
    expect(onContextMenu).not.toHaveBeenCalled();
});

test("Android's long-press contextmenu on a lifted card opens no menu and no native one", async () => {
    let event: MouseEvent | undefined;
    await press(
        HOLD_MS * 3,
        { x: 10, y: 80 },
        {
            whileHeld: (tile) => {
                event = contextMenuEvent('long-press');
                tile.dispatchEvent(event);
            },
        },
    );
    expect(onContextMenu).not.toHaveBeenCalled();
    expect(event?.defaultPrevented).toBe(true);
});

test('a right-click opens the menu', async () => {
    const tile = await renderCard();
    await act(async () => {
        tile.dispatchEvent(contextMenuEvent('right-click'));
    });
    expect(onContextMenu).toHaveBeenCalledTimes(1);
});
