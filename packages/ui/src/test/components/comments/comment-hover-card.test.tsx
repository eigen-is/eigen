// A comment's card floating at the rect a host reports: drawn as a board draws it, leaving the editor's focus alone,
// and telling the host when the pointer is on it or on its way to it, when it is clicked and when Radix wants it closed.
import { afterAll, expect, mock, test } from 'bun:test';
import type { CommentEntry } from '@workspace/lib/types/chat';
import type { CommentCard, CommentHover, CommentHoverTarget } from '@workspace/lib/types/comments';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const realDrive = { ...(await import('@workspace/lib/drive')) };
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useMediaResolver: () => ({ resolveMediaPath: () => undefined }),
}));
const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: 'me'.padEnd(32, '0'), email: 'me@example.com' } }),
}));
afterAll(() => {
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement, useState } = await import('react');
const { CommentHoverCard } = await import('../../../components/comments');

const cards: Record<string, CommentCard> = {
    a: { id: 'a', title: 'The title', description: '<p>The description</p>', chatName: 'thread-a.eigenchat' },
    b: { id: 'b', title: '', description: '<p>Another description</p>', chatName: 'thread-b.eigenchat' },
};
const entries: CommentEntry[] = [
    {
        chatName: 'thread-a.eigenchat',
        status: 'open',
        resolvedBy: null,
        resolvedAt: null,
        lastAuthor: null,
        lastActivityAt: null,
        messageCount: 3,
        createdAt: new Date(0),
        assignee: null,
        title: 'The title',
    },
];
const RECT = new DOMRect(100, 200, 10, 20);

// happy-dom lays nothing out, so with a viewport of no size floating-ui would flip the card to the other side.
Object.defineProperty(document.documentElement, 'clientWidth', { value: 1024 });
Object.defineProperty(document.documentElement, 'clientHeight', { value: 768 });

// Renders the card under a host that holds the target, as useCommentHover does, and closes on dismiss.
async function renderCard(cardId: string | null, isCardDeleted: (card: CommentCard) => boolean = () => false) {
    const seen: { setTarget: (target: CommentHoverTarget | null) => void } = { setTarget: () => {} };
    const dismiss = mock(() => seen.setTarget(null));
    const enterCard = mock(() => {});
    const leaveCard = mock(() => {});
    const onOpenCard = mock((_cardId: string) => {});
    const held = { current: false };
    function Host() {
        const [target, setTarget] = useState<CommentHoverTarget | null>(cardId ? { cardId, rect: RECT } : null);
        seen.setTarget = setTarget;
        return createElement(CommentHoverCard, {
            hover: { target, report: () => {}, enterCard, leaveCard, dismiss, held },
            cards,
            entries,
            side: 'right',
            isCardDeleted,
            onOpenCard,
        });
    }
    await renderInDocument(createElement(Host));
    return {
        held,
        dismiss,
        enterCard,
        leaveCard,
        onOpenCard,
        setTarget: (target: CommentHoverTarget | null) => act(async () => seen.setTarget(target)),
    };
}

const content = () => document.querySelector<HTMLElement>('[data-slot="popover-content"]');
const text = () => document.body.textContent ?? '';
const wrapperTransform = () =>
    document.querySelector<HTMLElement>('[data-radix-popper-content-wrapper]')?.style.transform;

test('nothing shows without a target', async () => {
    await renderCard(null);
    expect(content()).toBeNull();
});

test('the card shows its title, its description and what its index row holds', async () => {
    await renderCard('a');
    expect(text()).toContain('The title');
    expect(text()).toContain('The description');
    expect(text()).toContain('3 replies');
    expect(content()?.querySelector('.bg-destructive')).toBeNull();
});

test('an untitled card reads as a comment', async () => {
    await renderCard('b');
    expect(text()).toContain('Comment');
    expect(text()).toContain('Another description');
});

test('a card that counts as deleted shows as deleted, without its description', async () => {
    await renderCard('a', (card) => card.id === 'a');
    expect(text()).toContain('The title');
    expect(text()).toContain('This comment was deleted');
    expect(text()).not.toContain('The description');
});

test('a card the host no longer has renders nothing', async () => {
    await renderCard('gone');
    expect(content()).toBeNull();
});

test('the popover is as wide as a board card and draws no frame of its own', async () => {
    await renderCard('a');
    const classes = content()?.className.split(' ') ?? [];
    expect(classes).toContain('w-[254px]');
    expect(classes).toContain('p-0');
    expect(classes).toContain('border-0');
    expect(classes).toContain('bg-transparent');
    expect(classes).toContain('rounded-none');
    expect(classes).not.toContain('w-72');
    expect(classes).not.toContain('p-4');
    expect(content()?.getAttribute('data-align')).toBe('start');
    expect(content()?.getAttribute('data-side')).toBe('right');
});

test('it sits at the rect, and a new target moves it', async () => {
    const { setTarget } = await renderCard('a');
    expect(wrapperTransform()).toBe('translate(114px, 200px)');
    await setTarget({ cardId: 'b', rect: new DOMRect(300, 400, 10, 20) });
    expect(wrapperTransform()).toBe('translate(314px, 400px)');
    expect(text()).toContain('Another description');
});

test('an open card is not a dialog, so a keymap gated on one keeps working', async () => {
    await renderCard('a');
    expect(content()).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(content()?.getAttribute('role')).toBe('tooltip');
});

test('a click opens the card and closes the popover', async () => {
    const { onOpenCard, dismiss } = await renderCard('a');
    const frame = content()?.querySelector<HTMLElement>('.cursor-pointer');
    if (!frame) throw new Error('no clickable card');
    await act(async () => frame.click());
    expect(onOpenCard).toHaveBeenCalledWith('a');
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(content()).toBeNull();
});

test('a press on the card leaves the focus where it is, and the click it becomes still opens the card', async () => {
    const { onOpenCard } = await renderCard('a');
    const frame = content()?.querySelector<HTMLElement>('.cursor-pointer');
    if (!frame) throw new Error('no clickable card');
    let kept = true;
    await act(async () => {
        kept = frame.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        frame.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        frame.click();
    });
    expect(kept).toBe(false);
    expect(onOpenCard).toHaveBeenCalledWith('a');
});

test('Escape closes it through the host, and goes no further', async () => {
    const { dismiss } = await renderCard('a');
    const editor = document.createElement('div');
    document.body.append(editor);
    const heard = mock(() => {});
    editor.addEventListener('keydown', heard);
    document.addEventListener('keydown', heard);
    await act(async () => {
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    document.removeEventListener('keydown', heard);
    editor.remove();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(content()).toBeNull();
    expect(heard).not.toHaveBeenCalled();
});

test('opening and closing leave the focus in the editor', async () => {
    const editor = document.createElement('button');
    document.body.append(editor);
    editor.focus();
    const { setTarget } = await renderCard('a');
    expect(content()).not.toBeNull();
    expect(document.activeElement).toBe(editor);
    await setTarget(null);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.activeElement).toBe(editor);
    editor.remove();
});

// The card is laid out right of the anchor at RECT, with a gap between them, since happy-dom lays nothing out.
const CARD = new DOMRect(114, 200, 254, 64);

async function renderLaidOut() {
    const card = await renderCard('a');
    const element = content();
    if (!element) throw new Error('no popover');
    element.getBoundingClientRect = () => CARD;
    const moveTo = (x: number, y: number) =>
        act(async () => {
            document.body.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
        });
    return { ...card, moveTo };
}

test('the pointer on the card holds it, and off it lets it go', async () => {
    const { enterCard, leaveCard, moveTo } = await renderLaidOut();
    await moveTo(200, 230);
    await moveTo(200, 240);
    expect(enterCard).toHaveBeenCalledTimes(2);
    expect(leaveCard).not.toHaveBeenCalled();
    await moveTo(500, 500);
    expect(leaveCard).toHaveBeenCalledTimes(1);
});

// A slow hand crosses the gap, or the cell under the anchor, for longer than the grace after the host said it left.
test('the pointer on its way from the anchor to the card holds it, over the gap or below the anchor', async () => {
    const { enterCard, leaveCard, moveTo } = await renderLaidOut();
    await moveTo(105, 215);
    expect(enterCard).not.toHaveBeenCalled();
    await moveTo(108, 221);
    expect(enterCard).toHaveBeenCalledTimes(1);
    await moveTo(112, 225);
    await moveTo(120, 230);
    expect(leaveCard).not.toHaveBeenCalled();
    await moveTo(90, 240);
    expect(leaveCard).toHaveBeenCalledTimes(1);
});

test('the pointer leaving the anchor away from the card leaves the close to the host', async () => {
    const { enterCard, leaveCard, moveTo } = await renderLaidOut();
    await moveTo(105, 215);
    await moveTo(95, 215);
    await moveTo(105, 230);
    expect(enterCard).not.toHaveBeenCalled();
    expect(leaveCard).not.toHaveBeenCalled();
});

test('a pointer that strayed off the way has to come back over the anchor', async () => {
    const { enterCard, moveTo } = await renderLaidOut();
    await moveTo(105, 215);
    await moveTo(100, 240);
    await moveTo(110, 222);
    expect(enterCard).not.toHaveBeenCalled();
});

// The host reports the card's other cells as the card again, which ends the hold, and the gap after them reports null.
test('a slow way to the card over another cell of the same card keeps it open', async () => {
    const { useCommentHover } = await import('@workspace/lib/comments');
    const seen: { report: (target: CommentHoverTarget | null) => void } = { report: () => {} };
    function Host() {
        const hover = useCommentHover();
        seen.report = hover.report;
        return createElement(CommentHoverCard, {
            hover,
            cards,
            entries,
            side: 'right',
            isCardDeleted: () => false,
            onOpenCard: () => {},
        });
    }
    await renderInDocument(createElement(Host));
    const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
    const moveTo = (x: number, y: number) =>
        act(async () => {
            document.body.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
        });
    await act(async () => seen.report({ cardId: 'a', rect: RECT }));
    await wait(350);
    const element = content();
    if (!element) throw new Error('no popover');
    element.getBoundingClientRect = () => CARD;
    await moveTo(105, 215);
    await moveTo(108, 221);
    await act(async () => seen.report({ cardId: 'a', rect: RECT }));
    await act(async () => seen.report(null));
    await moveTo(200, 230);
    await wait(250);
    expect(content()).not.toBeNull();
});

test('the host reads whether the card is held: on its way and on it, and not once off the way', async () => {
    const { held, moveTo } = await renderLaidOut();
    await moveTo(105, 215);
    expect(held.current).toBe(false);
    await moveTo(108, 221);
    expect(held.current).toBe(true);
    await moveTo(200, 230);
    expect(held.current).toBe(true);
    await moveTo(500, 500);
    expect(held.current).toBe(false);
});

// A sheet reports the cell under the pointer on every move, so it leaves a held card alone, as the sheets editor does.
test("a host that reports on every move keeps a held card over another card's cell, until the pointer heads elsewhere", async () => {
    const { useCommentHover } = await import('@workspace/lib/comments');
    const seen: { report: (target: CommentHoverTarget | null) => void } = { report: () => {} };
    function Host() {
        const hover = useCommentHover();
        seen.report = (target) => {
            if (!hover.held.current) hover.report(target);
        };
        return createElement(CommentHoverCard, {
            hover,
            cards,
            entries,
            side: 'right',
            isCardDeleted: () => false,
            onOpenCard: () => {},
        });
    }
    await renderInDocument(createElement(Host));
    const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
    const moveTo = (x: number, y: number, over: CommentHoverTarget | null) =>
        act(async () => {
            document.body.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
            seen.report(over);
        });
    await act(async () => seen.report({ cardId: 'a', rect: RECT }));
    await wait(350);
    const element = content();
    if (!element) throw new Error('no popover');
    element.getBoundingClientRect = () => CARD;
    const below = { cardId: 'b', rect: new DOMRect(100, 220, 10, 20) };
    await moveTo(105, 215, { cardId: 'a', rect: RECT });
    await moveTo(108, 221, below);
    await wait(250);
    expect(text()).toContain('The title');
    await moveTo(100, 235, below);
    expect(text()).toContain('Another description');
});

// A mark may report itself before this move reaches the page, so a leave here would start a close over the mark.
test('the pointer coming back from the card to the anchor leaves the hold to the host', async () => {
    const { enterCard, leaveCard, moveTo } = await renderLaidOut();
    await moveTo(200, 230);
    await moveTo(105, 215);
    expect(enterCard).toHaveBeenCalledTimes(1);
    expect(leaveCard).not.toHaveBeenCalled();
});

// The card under the real hover, laid out at CARD once it opens on a report of `a`.
async function renderHovered() {
    const { useCommentHover } = await import('@workspace/lib/comments');
    const seen: { hover?: CommentHover } = {};
    function Host() {
        const hover = useCommentHover();
        seen.hover = hover;
        return createElement(CommentHoverCard, {
            hover,
            cards,
            entries,
            side: 'right',
            isCardDeleted: () => false,
            onOpenCard: () => {},
        });
    }
    await renderInDocument(createElement(Host));
    const hover = () => {
        if (!seen.hover) throw new Error('the hover did not render');
        return seen.hover;
    };
    const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
    const moveTo = (x: number, y: number) =>
        act(async () => {
            document.body.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
        });
    const run = (action: () => void) => act(async () => action());
    await run(() => hover().report({ cardId: 'a', rect: RECT }));
    await wait(350);
    const element = content();
    if (!element) throw new Error('no popover');
    element.getBoundingClientRect = () => CARD;
    return { hover, wait, moveTo, run };
}

test('a switch to another card while the pointer held the first lets the next left close it', async () => {
    const { hover, wait, moveTo, run } = await renderHovered();
    await moveTo(200, 230);
    await run(() => hover().report({ cardId: 'b', rect: new DOMRect(100, 400, 10, 20) }));
    await run(() => hover().report(null));
    await wait(200);
    expect(content()).toBeNull();
});

test('a report of the open card as the pointer comes back from it to the mark lets the next left close it', async () => {
    const { hover, wait, moveTo, run } = await renderHovered();
    await moveTo(200, 230);
    await moveTo(105, 210);
    await run(() => hover().report({ cardId: 'a', rect: RECT }));
    await run(() => hover().report(null));
    await wait(200);
    expect(content()).toBeNull();
});

test('dismiss while the pointer held the card closes it now, and the next card closes as usual', async () => {
    const { hover, wait, moveTo, run } = await renderHovered();
    await moveTo(200, 230);
    await run(() => hover().dismiss());
    expect(content()).toBeNull();
    await run(() => hover().report({ cardId: 'a', rect: RECT }));
    await wait(350);
    expect(content()).not.toBeNull();
    await run(() => hover().report(null));
    await wait(200);
    expect(content()).toBeNull();
});
