import { afterAll, afterEach, describe, expect, jest, mock, test } from 'bun:test';
import type { VectorFrame, VectorImageElement } from '@workspace/lib/vector';
import { DEFAULT_ELEMENT_PROPS, DEFAULT_SCENE_META, serializeBackgroundFill, slideExtent } from '@workspace/lib/vector';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

// The predicate walks up from the clicked node, so `instanceof Element` needs the window's Element as the global one.
// The module is imported after the window is in place. It pulls in React and the vector UI, and bun keeps those
// modules for the next test file, so they must not load without a window.
installHappyDom();

// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realDrive = { ...(await import('@workspace/lib/drive')) };
const resolver = {
    resolveMediaUrl: (name: string) => (name === 'gone.png' ? null : `https://files.test/${name}`),
};
mock.module('@workspace/lib/drive', () => ({ ...realDrive, useMediaResolver: () => resolver }));
afterAll(() => {
    mock.module('@workspace/lib/drive', () => realDrive);
});

const { act, createElement, useState } = await import('react');
const { deckOwnsClick, PresentMode, presentStep } = await import('../../../components/slides/present-mode');

describe('presentStep', () => {
    test('a click advances', () => {
        expect(presentStep(0, 3, 1)).toBe(1);
    });

    test('a click past the last slide leaves present mode', () => {
        expect(presentStep(2, 3, 1)).toBe(-1);
    });

    test('going back from the first slide stays put — it never exits', () => {
        expect(presentStep(0, 3, -1)).toBe(0);
    });

    test('an empty deck has nowhere to go', () => {
        expect(presentStep(0, 0, 1)).toBe(-1);
    });
});

describe('deckOwnsClick', () => {
    const slide = (html: string) => {
        document.body.innerHTML = html;
        return document.body.firstElementChild as Element;
    };

    test('a click on the slide itself moves the deck on', () => {
        expect(deckOwnsClick(slide('<div><p>a slide</p></div>').querySelector('p'))).toBe(true);
    });

    // Both the click and the context-menu handler ask this, so a link keeps its own menu the way it
    // keeps its own click.
    test("a press on a link is the link's — the deck stays put", () => {
        expect(deckOwnsClick(slide('<div><a href="https://example.com">source</a></div>').querySelector('a'))).toBe(
            false,
        );
    });

    test('a click on text inside a link counts as the link', () => {
        const el = slide('<div><a href="https://example.com"><strong>source</strong></a></div>');
        expect(deckOwnsClick(el.querySelector('strong'))).toBe(false);
    });

    test('an anchor with no href is not a link', () => {
        expect(deckOwnsClick(slide('<div><a>not a link</a></div>').querySelector('a'))).toBe(true);
    });

    test('a target that is not an element advances', () => {
        expect(deckOwnsClick(null)).toBe(true);
    });
});

const frame = (id: string, background = ''): VectorFrame => ({
    id,
    index: id,
    name: '',
    ...slideExtent(DEFAULT_SCENE_META),
    background,
    notes: '',
});

describe('the keys of a clicker', () => {
    test.each([
        ['space on the exit button presses it, not the deck', 'button', ' ', []],
        ['an arrow on the exit button still moves the deck', 'button', 'ArrowRight', ['next']],
        ['space on the slide moves the deck', '[tabindex="0"]', ' ', ['next']],
    ])('%s', async (_name, focused, key, moves) => {
        const moved: string[] = [];
        const { container, unmount } = await renderInDocument(
            createElement(PresentMode, {
                frame: frame('a'),
                elements: [],
                publishCursor: () => {},
                onNext: () => moved.push('next'),
                onPrev: () => moved.push('prev'),
                onExit: () => {},
            }),
        );
        const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        await act(async () => container.querySelector(focused)?.dispatchEvent(press));
        expect(moved).toEqual(moves);
        // The browser turns a space into the button's click only when nothing took the key.
        expect(press.defaultPrevented).toBe(moves.length > 0);
        await unmount();
    });
});

describe('the mouse of who presents', () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    test("goes out in the slide's own units, and is gone when it hides and when present mode ends", async () => {
        jest.useFakeTimers();
        const sent: ({ x: number; y: number } | null)[] = [];
        const { container, unmount } = await renderInDocument(
            createElement(PresentMode, {
                frame: frame('a'),
                elements: [],
                publishCursor: (point) => sent.push(point),
                onNext: () => {},
                onPrev: () => {},
                onExit: () => {},
            }),
        );
        const overlay = container.querySelector<HTMLElement>('[tabindex="0"]');
        // A slide of 1920 units drawn 960 px wide, under a black bar of 60 px.
        const slide = overlay?.querySelector<HTMLElement>('div');
        if (!overlay || !slide) throw new Error('present mode drew no slide');
        slide.getBoundingClientRect = () => new DOMRect(0, 60, 960, 540);
        const move = (clientX: number, clientY: number) =>
            act(
                async () =>
                    void overlay.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX, clientY })),
            );

        await move(480, 330);
        expect(sent).toEqual([{ x: 960, y: 540 }]);
        await act(async () => void jest.advanceTimersByTime(2_500));
        expect(sent).toEqual([{ x: 960, y: 540 }, null]);

        await move(0, 60);
        await unmount();
        expect(sent.slice(2)).toEqual([{ x: 0, y: 0 }, null]);
    });
});

describe('the next slide loads ahead', () => {
    // What the browser was asked to load, with the priority it had when the load began.
    const loads: { url: string; priority: string }[] = [];
    class FakeImage {
        public fetchPriority = 'auto';
        public set src(url: string) {
            loads.push({ url: url.replace('https://files.test/', ''), priority: this.fetchPriority });
        }
        public decode() {
            return Promise.reject(new Error('a broken picture'));
        }
    }
    const realImage = globalThis.Image;
    Object.assign(globalThis, { Image: FakeImage });
    afterAll(() => {
        Object.assign(globalThis, { Image: realImage });
    });
    afterEach(() => {
        loads.length = 0;
    });

    const picture = (frameId: string, mediaName: string): VectorImageElement => ({
        ...DEFAULT_ELEMENT_PROPS,
        id: mediaName,
        type: 'image',
        index: mediaName,
        frameId,
        mediaName,
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        angle: 0,
        corners: 'straight',
        objectFit: 'contain',
        crop: '',
        flipH: false,
        flipV: false,
    });
    const deck = [
        frame('a'),
        frame('b', serializeBackgroundFill({ type: 'image', mediaName: 'b-back.png', fit: 'cover' })),
        frame('c'),
    ];
    const pictures = () => [
        picture('a', 'a.png'),
        picture('b', 'b.png'),
        picture('b', 'gone.png'),
        picture('c', 'c.png'),
    ];

    async function present() {
        let edit = () => {};
        function Deck() {
            const [index, setIndex] = useState(0);
            const [elements, setElements] = useState(pictures);
            edit = () => setElements(pictures());
            return createElement(PresentMode, {
                frame: deck[index],
                nextFrame: deck[index + 1],
                elements,
                publishCursor: () => {},
                onNext: () => setIndex(index + 1),
                onPrev: () => setIndex(index - 1),
                onExit: () => {},
            });
        }
        const { container } = await renderInDocument(createElement(Deck));
        return {
            step: () => act(async () => container.querySelector<HTMLElement>('[tabindex="0"]')?.click()),
            edit: () => act(async () => edit()),
        };
    }

    test('each step loads the pictures and background of the one slide after it, at low priority', async () => {
        const { step } = await present();
        expect(loads).toEqual([
            { url: 'b.png', priority: 'low' },
            { url: 'b-back.png', priority: 'low' },
        ]);

        await step();
        expect(loads.slice(2)).toEqual([{ url: 'c.png', priority: 'low' }]);

        await step();
        expect(loads).toHaveLength(3);
    });

    test("a peer's edit that changes none of those pictures loads nothing again", async () => {
        const { edit } = await present();
        await edit();
        expect(loads.map(({ url }) => url)).toEqual(['b.png', 'b-back.png']);
    });
});
