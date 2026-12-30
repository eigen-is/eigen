// The browser a component test renders into: one happy-dom window borrowed onto globalThis, put back
// again in afterAll so later test files in the same bun process see the plain environment.
//
// Call this BEFORE the `await import(...)` lines that pull in React and the component under test.
// Those modules read `document`, `window` and the event constructors while they evaluate, so they may
// not be imported until the globals are in place — which is also why they are dynamic imports at all:
// a static `import` hoists above this call.

import { afterAll, afterEach, beforeAll } from 'bun:test';
import { Window } from 'happy-dom';
import { loadReact, unmountAllRoots } from './render-in-document';

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;

// Taken from the window even where bun already has one: happy-dom rejects a foreign Event instance,
// and Radix dispatches its own CustomEvents and calls EventTarget's methods off its prototype.
const OVERRIDDEN = [
    'EventTarget',
    'DOMParser',
    'DOMRect',
    'Event',
    'CustomEvent',
    'MouseEvent',
    'PointerEvent',
    'KeyboardEvent',
    'WheelEvent',
    'Node',
    'Element',
    'HTMLElement',
    'HTMLFormElement',
];

export type HappyDomOptions = {
    /**
     * Receives a trigger for every ResizeObserver the code under test constructs, so a test can
     * drive a re-measure itself — happy-dom lays nothing out, so nothing else ever fires one. Each
     * observed target reports its stubbed `getBoundingClientRect()` as the entry's `contentRect`.
     */
    onResizeObserver?: (callback: () => void) => void;
};

/** Installs the window and registers its own cleanup. Returns it, for the rare test that needs a
 * constructor off the window itself (a prototype descriptor, say). */
export function installHappyDom(options: HappyDomOptions = {}): Window {
    const window = new Window({ url: 'http://localhost:3000' });
    // Every borrowed global is remembered as it was and PUT BACK in afterAll, never cleared: bun has an
    // Event and a CustomEvent of its own, and anything running after this teardown would find
    // `undefined` where its native constructor used to be.
    const previous = new Map<string, unknown>();
    const borrow = (key: string, value: unknown) => {
        if (!previous.has(key)) previous.set(key, g[key]);
        g[key] = value;
    };

    for (const key of Object.getOwnPropertyNames(window)) {
        // biome-ignore lint/suspicious/noExplicitAny: reading the happy-dom window's own globals
        const value = (window as any)[key];
        if (g[key] === undefined && value !== undefined) borrow(key, value);
    }
    // biome-ignore lint/suspicious/noExplicitAny: reading the happy-dom window's own globals
    for (const key of OVERRIDDEN) borrow(key, (window as any)[key]);
    borrow('window', window);
    borrow('document', window.document);
    borrow('navigator', window.navigator);
    borrow('getComputedStyle', window.getComputedStyle.bind(window));
    borrow('IS_REACT_ACT_ENVIRONMENT', true);
    // happy-dom has no FontFaceSet. Code that waits for the fonts, or for each of their faces, gets a set
    // with no face and nothing to load.
    Object.defineProperty(window.document, 'fonts', {
        configurable: true,
        writable: true,
        value: {
            ready: Promise.resolve(),
            check: () => true,
            load: async () => [],
            [Symbol.iterator]: () => [][Symbol.iterator](),
        },
    });
    // happy-dom has no pointer capture, which a drag of a grip or a picture asks for.
    Object.assign(window.HTMLElement.prototype, { setPointerCapture: () => {} });
    // A query the component fires fails here instead of reaching whatever listens on the origin, such
    // as a dev server answering with its SPA page. A test may stub fetch over this; afterAll restores it.
    borrow('fetch', () => Promise.reject(new TypeError('A component test has no network')));

    const { onResizeObserver } = options;
    class FakeResizeObserver {
        private targets: Element[] = [];
        public constructor(callback: (entries: { target: Element; contentRect: DOMRect }[]) => void) {
            onResizeObserver?.(() =>
                callback(this.targets.map((target) => ({ target, contentRect: target.getBoundingClientRect() }))),
            );
        }
        public observe(target: Element) {
            this.targets.push(target);
        }
        public unobserve(target: Element) {
            this.targets = this.targets.filter((t) => t !== target);
        }
        public disconnect() {
            this.targets = [];
        }
    }
    borrow('ResizeObserver', FakeResizeObserver);
    // Radix and the canvas hooks paint inside one rAF; running it inline keeps every assertion on the
    // settled result.
    borrow('requestAnimationFrame', (callback: () => void) => {
        callback();
        return 0;
    });
    borrow('cancelAnimationFrame', () => {});

    // React loads before the first test, outside its timeout. Every root renderInDocument made is gone before the next
    // test, even one whose test timed out before it could unmount it.
    const react = loadReact();
    beforeAll(() => react);
    afterEach(unmountAllRoots);

    afterAll(async () => {
        // floating-ui positions asynchronously; let its pending work finish while the DOM is still there.
        await new Promise((resolve) => setTimeout(resolve, 0));
        for (const [key, value] of previous) g[key] = value;
    });

    return window;
}
