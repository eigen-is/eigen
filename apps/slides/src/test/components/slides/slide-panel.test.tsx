// A mouse drags a slide in the rail at once, and a finger only after a hold, so a swipe scrolls. A held slide let go in
// place opens its menu. Real scrolling and a menu that stays open after the finger leaves are proven in a browser.
import { afterEach, describe, expect, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { SlideSize, VectorFrame } from '@workspace/lib/vector';
import { SLIDE_SIZES } from '@workspace/lib/vector';
import { contextMenuEvent } from '@workspace/ui/test/context-menu-event';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { ContextMenuAnchor, useContextMenu } = await import('@workspace/ui/components/context-menu');
const { useSlideDnd } = await import('../../../components/slides/hooks/use-slide-dnd');
const { SlidePanel } = await import('../../../components/slides/slide-panel');

const deck = (size: SlideSize): VectorFrame[] =>
    ['f1', 'f2'].map((id, i) => ({ id, index: `a${i}`, name: '', ...SLIDE_SIZES[size], background: '', notes: '' }));

let lifted: string[] = [];
let moves: { id: string; afterId: string | null }[] = [];
let unmount = async () => {};
afterEach(async () => {
    await unmount();
    lifted = [];
    moves = [];
});

// The editor owns the drag and the slide menu, which a reader doesn't get. This harness owns them the same way, and its
// menu says which slide it is for.
function Rail({ frames, canEdit }: { frames: VectorFrame[]; canEdit: boolean }) {
    const dnd = useSlideDnd({ frames, moveFrame: (id, afterId) => moves.push({ id, afterId }) });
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
            onDragStart: (event) => {
                lifted.push(String(event.active.id));
                dnd.handleDragStart(event);
            },
            onDragEnd: dnd.handleDragEnd,
            onDragCancel: dnd.handleDragCancel,
            dragActiveId: dnd.dragActiveId,
        }),
        createElement(ContextMenuAnchor, { contextMenu: slideMenu, children: slideMenu.item }),
    );
}

async function renderRail(size: SlideSize = '16:9', canEdit = true) {
    const rendered = await renderInDocument(createElement(Rail, { frames: deck(size), canEdit }));
    unmount = rendered.unmount;
    const [first, second] = rendered.container.querySelectorAll('[aria-roledescription="sortable"]');
    if (!first || !second) throw new Error('the rail rendered no sortable slides');
    return { first, second };
}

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

async function hold(slide: Element) {
    await finger('start', slide, 10);
    await waitUntil(() => overlay() !== null, 'the held slide to lift');
}

// The overlay a drag picks up, shaped like the slide it carries.
async function dragOverlayRatio(size: SlideSize, canEdit = true): Promise<string> {
    const { first } = await renderRail(size, canEdit);
    await mouse('mousedown', first, 10);
    await mouse('mousemove', document, 40);
    return (overlay()?.style.aspectRatio ?? '').replaceAll(' ', '');
}

describe('SlidePanel drag overlay', () => {
    test('a 16:9 slide drags as a 16:9 card', async () => {
        expect(await dragOverlayRatio('16:9')).toBe('1920/1080');
    });

    test('a 4:3 slide drags as a 4:3 card', async () => {
        expect(await dragOverlayRatio('4:3')).toBe('1920/1440');
    });
});

test("a reader's rail picks up no slide, so their deck keeps its order", async () => {
    expect(await dragOverlayRatio('16:9', false)).toBe('');
});

test('a mouse that drags a slide away and back opens no menu', async () => {
    const { second } = await renderRail();
    await mouse('mousedown', second, 10);
    await mouse('mousemove', document, 40);
    expect(lifted).toEqual(['f2']);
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
        expect(lifted).toEqual([]);
        await finger('end', first, 30);
        // By the time a hold on the other slide lifts it, the swiped one would have been lifted too.
        await hold(second);
        expect(lifted).toEqual(['f2']);
    });

    test('a held slide let go in place opens its menu', async () => {
        const { second } = await renderRail();
        await hold(second);
        expect(menuText()).toBe('no menu');
        await finger('end', second, 10);
        expect(menuText()).toBe('f2');
    });

    test('a held slide let go on another one moves there and opens no menu', async () => {
        const { first, second } = await renderRail();
        // happy-dom lays nothing out, and the drop goes to the slide whose middle is nearest.
        first.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
        second.getBoundingClientRect = () => new DOMRect(0, 100, 100, 100);
        await hold(first);
        await finger('move', first, 160);
        await finger('end', first, 160);
        await waitUntil(() => overlay() === null, 'the drop');
        expect(moves).toEqual([{ id: 'f1', afterId: 'f2' }]);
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
