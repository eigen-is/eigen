// Following someone, with a fake screen in place of an editor. The screen shows a page of blocks, its scroll is the
// only number, and a view names the block at the top, so a test can load a picture above it. Peers come in as presence
// messages, and the frames and timers run by hand.

import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import type { WebsocketProvider } from 'y-websocket';
import type { FollowView, LastMoved } from '../../../components/collab';
import type { PeerState } from '../../awareness-peers';
import { offlinePresence, receivePeers } from '../../awareness-peers';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

const { happyDOM } = installHappyDom();

const { accountId, DocumentLayout, ME, mockAccounts, tabOf } = await import('../../document-people');
await mockAccounts();
const { act } = await import('react');
const { FollowedPointer, useFollow, useFollowMouse } = await import('../../../components/collab');
const { PeopleRow } = await import('../../../components/collab/people-row');
const { FollowBar } = await import('../../../components/collab/follow-bar');

type View = { page: string; block: string; moved?: LastMoved };

const FRAME_MS = 16;
let provider: WebsocketProvider;
let screen: { y: number; page: string; tops: Record<string, number>; refuses: boolean; shows: number };
let frames: ((now: number) => void)[] = [];
let now = 0;
const reduceMotion = (on: boolean) => {
    happyDOM.settings.device.prefersReducedMotion = on ? 'reduce' : 'no-preference';
};

const realFrames = { request: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame };
beforeEach(() => {
    provider = offlinePresence();
    screen = { y: 0, page: 'a', tops: { top: 0, middle: 400, end: 900, far: 50_000 }, refuses: false, shows: 0 };
    frames = [];
    now = 0;
    reduceMotion(false);
    jest.useFakeTimers();
    globalThis.requestAnimationFrame = (callback) => frames.push(callback);
    globalThis.cancelAnimationFrame = (id) => void (frames[id - 1] = () => {});
});
afterEach(() => {
    provider.destroy();
    jest.useRealTimers();
});
afterAll(() => {
    globalThis.requestAnimationFrame = realFrames.request;
    globalThis.cancelAnimationFrame = realFrames.cancel;
});

function drawFrame(frameMs = FRAME_MS) {
    now += frameMs;
    for (const frame of frames.splice(0)) frame(now);
}

const fakeView: FollowView<View> = {
    read: (moved) => ({ page: screen.page, block: String(screen.y), moved }),
    parse: ({ view }) =>
        view !== null && typeof view === 'object' && 'block' in view && typeof view.block === 'string'
            ? { block: view.block, page: 'page' in view && typeof view.page === 'string' ? view.page : 'a' }
            : null,
    resolve: ({ page, block }) => (block in screen.tops ? { page, at: { y: screen.tops[block] } } : null),
    current: () => ({ page: screen.page, at: { y: screen.y } }),
    show: ({ page, at }) => {
        if (screen.refuses) return false;
        screen.shows++;
        screen.page = page ?? '';
        screen.y = at.y;
        return true;
    },
    cursorField: 'cell',
};

function Editor() {
    const follow = useFollow(provider, fakeView);
    const mouse = useFollowMouse(provider, follow.publishes, (x, y) => ({ x, y: y + screen.y }));
    return (
        <div data-testid="page" data-follows={follow.follows} tabIndex={-1} {...mouse}>
            <FollowedPointer
                provider={provider}
                follow={follow}
                place={({ x, y }) => (typeof x === 'number' && typeof y === 'number' ? { x, y: y - screen.y } : null)}
            />
        </div>
    );
}

const sees = (block: string, page = 'a') => ({ view: { page, block } });

async function openDocument() {
    const { container, unmount } = await renderInDocument(
        <DocumentLayout>
            <PeopleRow />
            <Editor />
            <FollowBar />
        </DocumentLayout>,
    );
    const page = container.querySelector<HTMLElement>('[data-testid="page"]') ?? container;
    const send = (event: Event, target: EventTarget = page) => act(async () => void target.dispatchEvent(event));
    const picture = (person: string) => container.querySelector<HTMLElement>(`[aria-label="Follow ${person} Account"]`);
    const stopButton = () =>
        [...container.querySelectorAll<HTMLElement>('button')].find((button) => button.textContent === 'Stop') ?? null;
    // As a mouse does it: the press comes first, and focuses the button unless a handler prevents that.
    const clickOn = async (button: HTMLElement | null) => {
        if (!button) throw new Error('no button to click');
        await send(new PointerEvent('pointerdown', { bubbles: true }), button);
        const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        await send(press, button);
        if (!press.defaultPrevented) button.focus();
        await send(new MouseEvent('click', { bubbles: true }), button);
    };
    return {
        page,
        unmount,
        receive: (states: Record<number, PeerState | null>) => act(async () => receivePeers(provider, states)),
        run: (ms: number, frameMs = FRAME_MS) =>
            act(async () => {
                for (let t = 0; t < ms; t += frameMs) {
                    jest.advanceTimersByTime(frameMs);
                    drawFrame(frameMs);
                }
            }),
        click: (person: string) => clickOn(picture(person)),
        clickStop: () => clickOn(stopButton()),
        press: async (key: string, target?: EventTarget) => {
            const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
            await send(event, target);
            return event;
        },
        wheel: () => send(new WheelEvent('wheel', { bubbles: true, deltaY: 40 })),
        send,
        bar: () => container.querySelector('[role="status"]')?.textContent ?? null,
        stopButton,
        picture,
        arrow: () => {
            const { visibility, transform } = page.querySelector<HTMLElement>('.absolute.top-0')?.style ?? {};
            return visibility === 'hidden' ? null : (transform ?? null);
        },
        follows: () => page.dataset.follows,
        sent: () => provider.awareness.getLocalState() ?? {},
    };
}

async function followAnna(fields: PeerState = sees('middle')) {
    const doc = await openDocument();
    await doc.receive({ 1: tabOf('anna', fields) });
    await doc.click('anna');
    return doc;
}

describe('following someone', () => {
    test('a click on a picture goes to that view, stands still there and says so', async () => {
        const doc = await followAnna();
        expect(doc.bar()).toBe('Following anna Account');
        expect(doc.picture('anna')?.getAttribute('aria-pressed')).toBe('true');
        expect(doc.sent().following).toBe(accountId('anna'));

        await doc.run(200);
        expect(screen.y).toBeGreaterThan(0);
        expect(screen.y).toBeLessThan(400);
        await doc.run(2_000);
        expect(screen.y).toBe(400);
        const { shows } = screen;
        await doc.run(500);
        expect(screen.shows).toBe(shows);
    });

    test('the view goes on with each new place, and a page is a switch without movement', async () => {
        const doc = await followAnna();
        await doc.run(100);
        await doc.receive({ 1: tabOf('anna', sees('end')) });
        await doc.run(2_000);
        expect(screen.y).toBe(900);

        await doc.receive({ 1: tabOf('anna', sees('middle', 'b')) });
        await doc.run(FRAME_MS);
        expect(screen).toMatchObject({ page: 'b', y: 400 });
    });

    test('a place far away is a jump to a screen and a half short of it first', async () => {
        const doc = await followAnna(sees('far'));
        await doc.run(FRAME_MS * 2);
        expect(screen.y).toBeGreaterThanOrEqual(50_000 - 1.5 * window.innerHeight);
        expect(screen.y).toBeLessThan(50_000 - window.innerHeight);
    });

    test('what loads above the place moves the screen at once', async () => {
        const doc = await followAnna();
        await doc.run(2_000);
        screen.tops.middle = 700;
        await doc.run(FRAME_MS);
        expect(screen.y).toBe(700);
        // And once more while it moves to the next place, which it keeps doing.
        await doc.receive({ 1: tabOf('anna', sees('end')) });
        await doc.run(100);
        const { y } = screen;
        screen.tops.end += 10_000;
        await doc.run(FRAME_MS);
        expect(screen.y).toBeGreaterThan(y + 10_000);
        expect(screen.y).toBeLessThan(10_900);
    });

    test('with less motion asked for, every change is a jump', async () => {
        reduceMotion(true);
        const doc = await followAnna();
        await doc.run(FRAME_MS);
        expect(screen.y).toBe(400);
    });

    test('a view that is broken or on a block that is gone changes nothing', async () => {
        const doc = await followAnna();
        await doc.run(2_000);
        for (const view of [null, 'x', { block: 7 }, { page: 'b', block: 'gone' }]) {
            await doc.receive({ 1: tabOf('anna', { view }) });
            await doc.run(500);
            expect(screen).toMatchObject({ page: 'a', y: 400 });
        }
        expect(doc.bar()).toBe('Following anna Account');
    });

    test('a screen that cannot go there ends it', async () => {
        const doc = await openDocument();
        screen.refuses = true;
        await doc.receive({ 1: tabOf('anna', sees('middle', 'b')) });
        await doc.click('anna');
        await doc.run(100);
        expect(doc.bar()).toBeNull();
        expect(doc.sent().following).toBeNull();
    });
});

describe('what stops it', () => {
    test('a press, a key, a wheel, Stop, the picture again and Esc', async () => {
        const doc = await followAnna();
        const stops: Record<string, () => Promise<unknown>> = {
            press: () => doc.send(new PointerEvent('pointerdown', { bubbles: true })),
            'a press elsewhere in the window': () =>
                doc.send(new PointerEvent('pointerdown', { bubbles: true }), document.body),
            key: () => doc.press('a'),
            wheel: () => doc.wheel(),
            Stop: () => doc.clickStop(),
            'the picture again': () => doc.click('anna'),
            Esc: () => doc.press('Escape'),
        };
        for (const [name, stop] of Object.entries(stops)) {
            await doc.run(1_000);
            expect([name, doc.bar()]).toEqual([name, 'Following anna Account']);
            await stop();
            expect([name, doc.bar(), doc.sent().following]).toEqual([name, null, null]);
            await doc.click('anna');
        }
    });

    test('a frame that comes before React heard of the input moves nothing', async () => {
        const doc = await followAnna();
        await doc.run(300);
        const { shows } = screen;
        await act(async () => {
            doc.page.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 }));
            drawFrame();
        });
        expect([doc.bar(), screen.shows]).toEqual([null, shows]);
    });

    test('not a mouse that moves, a modifier key alone, or a press and a key on the pictures and the bar', async () => {
        const doc = await followAnna();
        await doc.send(new PointerEvent('pointermove', { bubbles: true }));
        for (const key of ['Shift', 'Control', 'Alt', 'Meta']) await doc.press(key);
        await doc.press(' ', doc.picture('anna') ?? undefined);
        await doc.send(new PointerEvent('pointerdown', { bubbles: true }), doc.stopButton() ?? document);
        await doc.send(new Event('scroll', { bubbles: true }));
        expect(doc.bar()).toBe('Following anna Account');
    });

    test('the focus stays in the document at a click on a picture and on Stop', async () => {
        const doc = await openDocument();
        await doc.receive({ 1: tabOf('anna', sees('middle')) });
        doc.page.focus();
        await doc.click('anna');
        expect([doc.bar(), document.activeElement === doc.page]).toEqual(['Following anna Account', true]);
        await doc.clickStop();
        expect([doc.bar(), document.activeElement === doc.page]).toEqual([null, true]);
    });

    test('a wheel that still runs on from before the click does not count until it was quiet once', async () => {
        const doc = await openDocument();
        await doc.receive({ 1: tabOf('anna', sees('middle')) });
        await doc.wheel();
        await doc.click('anna');
        for (let i = 0; i < 20; i++) {
            await doc.run(50);
            await doc.wheel();
        }
        expect(doc.bar()).toBe('Following anna Account');
        await doc.run(300);
        await doc.wheel();
        expect(doc.bar()).toBeNull();
    });

    test('Esc stops it and closes nothing else', async () => {
        const doc = await followAnna();
        let heard = 0;
        const listener = () => heard++;
        document.addEventListener('keydown', listener, true);
        const event = await doc.press('Escape');
        expect([heard, event.defaultPrevented]).toEqual([0, true]);
        await doc.press('Escape');
        expect(heard).toBe(1);
        document.removeEventListener('keydown', listener, true);
    });

    test('a click on another picture follows that person', async () => {
        const doc = await followAnna();
        await doc.receive({ 2: tabOf('tom', sees('end')) });
        await doc.click('tom');
        await doc.run(2_000);
        expect([doc.bar(), screen.y]).toEqual(['Following tom Account', 900]);
        expect(doc.picture('anna')?.getAttribute('aria-pressed')).toBe('false');
    });
});

describe('a person who goes', () => {
    test('is waited for while the view stands still, and followed on when they are back', async () => {
        const doc = await openDocument();
        expect(doc.follows()).toBe('false');
        await doc.receive({ 1: tabOf('anna', sees('middle')) });
        await doc.click('anna');
        expect(doc.follows()).toBe('true');
        await doc.run(2_000);
        await doc.receive({ 1: null });
        await doc.run(5_000);
        expect([doc.bar(), screen.y, doc.follows()]).toEqual(['Waiting for anna Account', 400, 'true']);
        // A reload has a new awareness id.
        await doc.receive({ 9: tabOf('anna', sees('end')) });
        await doc.run(2_000);
        expect([doc.bar(), screen.y]).toEqual(['Following anna Account', 900]);
        expect(doc.sent().following).toBe(accountId('anna'));
    });

    test('ends it after half a minute', async () => {
        const doc = await followAnna();
        await doc.receive({ 1: null });
        // The first moments still count as here, for a drop nobody needs to see.
        await doc.run(2_500, 500);
        await doc.run(29_000, 500);
        expect(doc.bar()).toBe('Waiting for anna Account');
        await doc.run(1_500, 500);
        expect([doc.bar(), doc.follows()]).toEqual([null, 'false']);
    });
});

describe('who is watched', () => {
    test('of someone with two tabs, the one that changed its view last', async () => {
        const doc = await followAnna(sees('middle'));
        await doc.receive({ 2: tabOf('anna', sees('end')) });
        await doc.run(2_000);
        expect(screen.y).toBe(900);
        // A mouse is no change of view.
        await doc.receive({ 1: tabOf('anna', { ...sees('middle'), mouse: { x: 1, y: 1 } }) });
        await doc.run(2_000);
        expect(screen.y).toBe(900);
        await doc.receive({ 1: tabOf('anna', sees('top')) });
        await doc.run(2_000);
        expect(screen.y).toBe(0);
    });

    test('a hidden tab, which sends no view, does not count', async () => {
        const doc = await followAnna({ view: null });
        await doc.receive({ 2: tabOf('anna', sees('end')) });
        await doc.receive({ 1: tabOf('anna', { view: null, mouse: { x: 1, y: 1 } }) });
        await doc.run(2_000);
        expect(screen.y).toBe(900);
    });

    test('the last person of a chain, while the bar names the one you clicked', async () => {
        const doc = await followAnna({ following: accountId('tom') });
        await doc.receive({ 2: tabOf('tom', sees('end')) });
        await doc.run(2_000);
        expect([doc.bar(), screen.y]).toEqual(['Following anna Account', 900]);
        // Anna scrolls herself, so she leads from now on.
        await doc.receive({ 1: tabOf('anna', { following: null, ...sees('middle') }) });
        await doc.run(2_000);
        expect(screen.y).toBe(400);
    });

    test('two who follow each other stand still until one scrolls, and the other goes along', async () => {
        const doc = await followAnna({ following: ME });
        // Another tab of mine, which Anna's follow makes send its view, leads nobody back to me.
        await doc.receive({ 5: tabOf('me', sees('end')) });
        await doc.run(1_000);
        expect(screen.shows).toBe(0);
        expect(doc.sent().view ?? null).toBeNull();

        await doc.receive({ 1: tabOf('anna', { following: null, ...sees('end') }), 5: null });
        await doc.run(2_000);
        expect(screen.y).toBe(900);

        await doc.receive({ 1: tabOf('anna', { following: ME }) });
        await doc.wheel();
        await doc.run(200);
        expect(doc.sent().view).toMatchObject({ block: '900' });
    });

    test('a chain that comes back to someone else in it ends in nobody', async () => {
        const doc = await followAnna({ following: accountId('tom'), ...sees('middle') });
        await doc.receive({ 2: tabOf('tom', { following: accountId('anna'), ...sees('end') }) });
        await doc.run(1_000);
        expect(screen.shows).toBe(0);
    });
});

describe('what a tab sends', () => {
    test('a view only while someone follows its user, and only when it changed', async () => {
        const doc = await openDocument();
        await doc.receive({ 1: tabOf('anna', { following: accountId('tom') }) });
        await doc.run(500);
        expect('view' in doc.sent()).toBe(false);

        await doc.receive({ 1: tabOf('anna', { following: ME }) });
        expect(doc.sent().view).toMatchObject({ block: '0' });
        let messages = 0;
        provider.awareness.on('update', () => messages++);
        await doc.run(1_000);
        expect(messages).toBe(0);
        screen.y = 250;
        await doc.run(1_000);
        expect([messages, doc.sent().view]).toMatchObject([1, { block: '250' }]);

        await doc.receive({ 1: tabOf('anna') });
        expect(doc.sent().view).toBeNull();
    });

    test('no view from a hidden tab', async () => {
        const doc = await openDocument();
        await doc.receive({ 1: tabOf('anna', { following: ME }) });
        const visibility = (hidden: boolean) => {
            Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
            return doc.send(new Event('visibilitychange'), document);
        };
        await visibility(true);
        expect(doc.sent().view).toBeNull();
        await visibility(false);
        expect(doc.sent().view).toMatchObject({ block: '0' });
    });

    test('what it moved last, its mouse or its cell', async () => {
        const doc = await openDocument();
        await doc.receive({ 1: tabOf('anna', { following: ME }) });
        const moved = async () => {
            await doc.run(200);
            return doc.sent().view;
        };
        const moveMouse = (clientX: number) =>
            doc.send(new PointerEvent('pointermove', { bubbles: true, clientX, clientY: 6 }));
        expect(await moved()).toMatchObject({ moved: 'cursor' });
        await moveMouse(5);
        await moved();
        await moveMouse(7);
        expect(await moved()).toMatchObject({ moved: 'mouse' });
        provider.awareness.setLocalStateField('cell', { row: 2 });
        expect(await moved()).toMatchObject({ moved: 'cursor' });
        await moveMouse(9);
        expect(await moved()).toMatchObject({ moved: 'mouse' });
        // Someone else's edit makes the editor send the same cell again.
        provider.awareness.setLocalStateField('cell', { row: 2 });
        expect(await moved()).toMatchObject({ moved: 'mouse' });
    });

    test('a mouse that rests while someone starts to follow did not move last', async () => {
        const doc = await openDocument();
        await doc.send(new PointerEvent('pointermove', { bubbles: true, clientX: 5, clientY: 6 }));
        await doc.receive({ 1: tabOf('anna', { following: ME }) });
        await doc.run(500);
        expect(doc.sent()).toMatchObject({ mouse: { x: 5, y: 6 }, view: { moved: 'cursor' } });
    });

    test('its mouse again when the content moves under it, and nothing while both stand still', async () => {
        const doc = await openDocument();
        await doc.receive({ 1: tabOf('anna', { following: ME }) });
        await doc.send(new PointerEvent('pointermove', { bubbles: true, clientX: 5, clientY: 6 }));
        await doc.run(500);
        expect(doc.sent().mouse).toEqual({ x: 5, y: 6 });

        screen.y = 3_000;
        await doc.wheel();
        await doc.run(200);
        expect(doc.sent()).toMatchObject({ mouse: { x: 5, y: 3_006 }, view: { block: '3000', moved: 'mouse' } });
        let messages = 0;
        provider.awareness.on('update', () => messages++);
        await doc.run(1_000);
        expect(messages).toBe(0);

        // Off the document there is no place to send, however far it scrolls on.
        await doc.send(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
        screen.y = 6_000;
        await doc.run(200);
        expect(doc.sent().mouse).toBeNull();
    });

    test('a cell that moved last stays so while the screen scrolls after it under a still mouse', async () => {
        const doc = await openDocument();
        await doc.receive({ 1: tabOf('anna', { following: ME }) });
        await doc.send(new PointerEvent('pointermove', { bubbles: true, clientX: 5, clientY: 6 }));
        await doc.run(200);
        expect(doc.sent().view).toMatchObject({ moved: 'mouse' });
        provider.awareness.setLocalStateField('cell', { row: 90 });
        for (const y of [500, 1_000, 1_500]) {
            screen.y = y;
            await doc.run(100, 10);
            expect(doc.sent()).toMatchObject({ mouse: { y: y + 6 }, view: { moved: 'cursor' } });
        }
    });

    test('its mouse only while someone follows, at once when it rests, and nothing when it leaves', async () => {
        const doc = await openDocument();
        await doc.send(new PointerEvent('pointermove', { bubbles: true, clientX: 5, clientY: 6 }));
        expect('mouse' in doc.sent()).toBe(false);
        await doc.receive({ 1: tabOf('anna', { following: ME }) });
        expect(doc.sent().mouse).toEqual({ x: 5, y: 6 });
        await doc.send(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
        expect(doc.sent().mouse).toBeNull();
        await doc.send(new PointerEvent('pointermove', { bubbles: true, clientX: 7, clientY: 8 }));
        await doc.run(100);
        await doc.receive({ 1: tabOf('anna') });
        expect(doc.sent().mouse).toBeNull();
    });
});

describe('the mouse of the person you follow', () => {
    test('starts where it is, eases to where it goes, and moves with the content at once', async () => {
        const doc = await followAnna({ ...sees('top'), mouse: { x: 100, y: 50 } });
        expect(doc.arrow()).toBe('translate(100px, 50px)');
        await doc.receive({ 1: tabOf('anna', { ...sees('top'), mouse: { x: 200, y: 50 } }) });
        await doc.run(48);
        const [, x] = doc.arrow()?.match(/translate\(([\d.]+)px/) ?? [];
        expect(Number(x)).toBeGreaterThan(100);
        expect(Number(x)).toBeLessThan(200);
        await doc.run(1_000);
        expect(doc.arrow()).toBe('translate(200px, 50px)');

        reduceMotion(true);
        await doc.receive({ 1: tabOf('anna', { ...sees('middle'), mouse: { x: 200, y: 50 } }) });
        await doc.run(FRAME_MS);
        expect(doc.arrow()).toBe('translate(200px, -350px)');
    });

    test('is gone while it is nowhere on this screen, and then stands where it comes back', async () => {
        const nowhere = { ...sees('top'), mouse: { on: 'a card that is hidden here' } };
        const doc = await followAnna(nowhere);
        expect(doc.arrow()).toBeNull();
        await doc.receive({ 1: tabOf('anna', { ...sees('top'), mouse: { x: 100, y: 50 } }) });
        await doc.run(FRAME_MS);
        expect(doc.arrow()).toBe('translate(100px, 50px)');
        await doc.receive({ 1: tabOf('anna', nowhere) });
        await doc.run(FRAME_MS);
        expect(doc.arrow()).toBeNull();
        await doc.receive({ 1: tabOf('anna', { ...sees('top'), mouse: { x: 900, y: 50 } }) });
        await doc.run(FRAME_MS);
        expect(doc.arrow()).toBe('translate(900px, 50px)');
    });

    test('goes away when it leaves and when you stop', async () => {
        const doc = await followAnna({ ...sees('top'), mouse: { x: 100, y: 50 } });
        await doc.receive({ 1: tabOf('anna', { ...sees('top'), mouse: null }) });
        expect(doc.arrow()).toBeNull();
        await doc.receive({ 1: tabOf('anna', { ...sees('top'), mouse: { x: 1, y: 2 } }) });
        expect(doc.arrow()).toBe('translate(1px, 2px)');
        await doc.press('Escape');
        expect(doc.arrow()).toBeNull();
    });
});
