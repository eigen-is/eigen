// A mouse drags a slide in the rail at once, and a finger only after a hold, so a swipe scrolls. A held slide let go in
// place opens its menu. Real scrolling and a menu that stays open after the finger leaves need a browser.
import { afterEach, describe, expect, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { VectorFrame } from '@workspace/lib/vector';
import { contextMenuEvent } from '@workspace/ui/test/context-menu-event';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { ContextMenuAnchor, useContextMenu } = await import('@workspace/ui/components/context-menu');
const { SlidePanel } = await import('../../../components/slides/slide-panel');

const deck = (height: number): VectorFrame[] =>
    ['f1', 'f2'].map((id, i) => ({ id, index: `a${i}`, name: '', width: 1920, height, background: '', notes: '' }));

let moves: { id: string; afterId: string | null }[] = [];
let unmount = async () => {};
afterEach(async () => {
    // Cancels a drag the test left running, which listens on in the document and would drop its slide in the next test.
    await send(window, new Event('resize'));
    await unmount();
    moves = [];
});

// The editor owns the slide menu, which a reader doesn't get. This harness owns it the same way, and its menu says which
// slide it is for.
function Rail({ frames, canEdit }: { frames: VectorFrame[]; canEdit: boolean }) {
    const slideMenu = useContextMenu<string>();
    return createElement(
        'div',
        null,
        createElement(SlidePanel, {
            frames,
            slideMenu: canEdit ? slideMenu : undefined,
            elements: [],
            activeFrameId: 'f1',
            onSelectFrame: () => {},
            moveFrame: (id, afterId) => moves.push({ id, afterId }),
        }),
        createElement(ContextMenuAnchor, { contextMenu: slideMenu, children: slideMenu.item }),
    );
}

async function renderRail(height = 1080, canEdit = true) {
    const rendered = await renderInDocument(createElement(Rail, { frames: deck(height), canEdit }));
    unmount = rendered.unmount;
    const [first, second] = rendered.container.querySelectorAll<HTMLElement>('[aria-roledescription="sortable"]');
    if (!first || !second) throw new Error('the rail rendered no sortable slides');
    return { first, second };
}

const isLifted = (slide: HTMLElement) => slide.style.opacity === '0.3';
const overlay = () => document.querySelector<HTMLElement>('.border-primary');
const menuText = () => document.querySelector('[role="menu"]')?.textContent ?? 'no menu';

const send = (target: EventTarget, event: Event) => act(async () => void target.dispatchEvent(event));

const mouse = (type: string, target: EventTarget, clientY: number) =>
    send(target, new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY }));

// A finger sends a pointer event and then its touch event.
async function finger(type: 'start' | 'move' | 'end', target: Element, clientY: number) {
    const at = { clientX: 10, clientY };
    const pointerType = { start: 'pointerdown', move: 'pointermove', end: 'pointerup' }[type];
    const pointer = new PointerEvent(pointerType, { bubbles: true, isPrimary: true, pointerType: 'touch' });
    // happy-dom's PointerEvent drops the coordinates of its init dict.
    Object.defineProperties(pointer, { clientX: { value: 10 }, clientY: { value: clientY } });
    await send(target, pointer);
    const touches = type === 'end' ? [] : [new Touch({ identifier: 1, target, ...at })];
    await send(target, new TouchEvent(`touch${type}`, { bubbles: true, cancelable: true, touches }));
}

async function hold(slide: Element, clientY = 10) {
    await finger('start', slide, clientY);
    await waitUntil(() => overlay() !== null, 'the held slide to lift');
}

// The overlay a drag picks up, shaped like the slide it carries, and its share of the card's column.
async function dragOverlay(height: number, canEdit = true): Promise<{ ratio: string; width: string }> {
    const { first } = await renderRail(height, canEdit);
    await mouse('mousedown', first, 10);
    await mouse('mousemove', document, 40);
    const style = overlay()?.style;
    return { ratio: (style?.aspectRatio ?? '').replaceAll(' ', ''), width: style?.width ?? '' };
}

describe('SlidePanel drag overlay', () => {
    test.each([1080, 1440, 2715.42])('a 1920 by %s slide drags as a card of that shape', async (height) => {
        expect((await dragOverlay(height)).ratio).toBe(`1920/${height}`);
    });

    test.each([
        [1080, '100%'],
        [7680, '25%'],
    ])(
        'a 1920 by %s slide drags as a card %s wide, so a tall one is no taller than a square',
        async (height, width) => {
            expect((await dragOverlay(height)).width).toBe(width);
        },
    );
});

test("a reader's rail picks up no slide, so their deck keeps its order", async () => {
    expect((await dragOverlay(1080, false)).ratio).toBe('');
});

test('a mouse that drags a slide away and back opens no menu', async () => {
    const { second } = await renderRail();
    await mouse('mousedown', second, 10);
    await mouse('mousemove', document, 40);
    expect(isLifted(second)).toBe(true);
    await mouse('mousemove', document, 10);
    await mouse('mouseup', document, 10);
    await waitUntil(() => overlay() === null, 'the drop');
    expect(menuText()).toBe('no menu');
});

describe('a finger on the slide rail', () => {
    test('a swipe lifts no slide', async () => {
        const { first, second } = await renderRail();
        await finger('start', first, 60);
        await finger('move', first, 30);
        expect(isLifted(first)).toBe(false);
        await finger('end', first, 30);
        // By the time a hold on the other slide lifts it, the swiped one would have been lifted too.
        await hold(second);
        expect([first, second].map(isLifted)).toEqual([false, true]);
    });

    test('a held slide let go in place opens its menu', async () => {
        const { second } = await renderRail();
        await hold(second);
        expect(menuText()).toBe('no menu');
        await finger('end', second, 10);
        expect(menuText()).toBe('f2');
    });

    test.each([
        ['down', 'f1', 160, 'f2'],
        ['up, to the front', 'f2', 40, null],
    ])('a held slide let go on another one %s moves there and opens no menu', async (_way, id, dropY, afterId) => {
        const { first, second } = await renderRail();
        // happy-dom lays nothing out, and the drop goes to the slide whose middle is nearest.
        first.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
        second.getBoundingClientRect = () => new DOMRect(0, 100, 100, 100);
        const held = id === 'f1' ? first : second;
        await hold(held, id === 'f1' ? 10 : 110);
        await finger('move', held, dropY);
        await finger('end', held, dropY);
        await waitUntil(() => overlay() === null, 'the drop');
        expect(moves).toEqual([{ id, afterId }]);
        expect(menuText()).toBe('no menu');
    });

    test("Android's long-press contextmenu on a lifted slide opens no menu and no native one", async () => {
        const { second } = await renderRail();
        await hold(second);
        const event = contextMenuEvent('long-press');
        await send(second.firstElementChild ?? second, event);
        expect(menuText()).toBe('no menu');
        expect(event.defaultPrevented).toBe(true);
    });

    test('a drag the browser cancels drops the slide, and a right-click opens the menu again', async () => {
        const { second } = await renderRail();
        await hold(second);
        await send(window, new Event('resize'));
        await waitUntil(() => overlay() === null, 'the canceled slide to drop');
        await send(second.firstElementChild ?? second, contextMenuEvent('right-click'));
        expect(menuText()).toBe('f2');
    });
});
