// The canvas paints a frame only when something it shows changed: an arrow that keeps the view in place draws none,
// while a typed value, a format, a sheet switch and a landing of rule answers each draw the frame once. The
// worker's answer to an edit lands in a later frame of its own, so a gesture's posts are kept back while it is counted.

import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { inputOp, workbookOf } from '../../book';
import { documentOf } from '../../document';
import { workers } from '../../workers';

const window = installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { detectPlatform } = await import('@tanstack/react-hotkeys');
const { Workbook } = await import('../../../components/Workbook');
const frameModule = await import('../../../state/render/frame');

// happy-dom lays nothing out, and the grid skips a frame on a 0 × 0 surface. Every happy-dom window shares one
// HTMLElement class, so the stubs are undone after this file.
const elementPrototype = window.HTMLElement.prototype;
const realSizes = new Map<string, PropertyDescriptor | undefined>();
for (const key of ['clientWidth', 'clientHeight']) {
    realSizes.set(key, Object.getOwnPropertyDescriptor(elementPrototype, key));
    Object.defineProperty(elementPrototype, key, { configurable: true, get: () => 600 });
}

const draws = spyOn(frameModule, 'drawFrame').mockImplementation(() => {});
const scrolls = spyOn(frameModule, 'scrollFrame').mockImplementation(() => true);

afterAll(() => {
    for (const [key, descriptor] of realSizes) {
        if (descriptor) Object.defineProperty(elementPrototype, key, descriptor);
        else Reflect.deleteProperty(elementPrototype, key);
    }
    draws.mockRestore();
    scrolls.mockRestore();
});

// The worker's posts land in the Session's frame, and the grid paints their version in the frame after it.
const settle = () =>
    act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => requestAnimationFrame(resolve));
    });

let unmount = async () => {};
afterEach(async () => {
    workers.keep(false);
    workers.deliver();
    await unmount();
});

async function mountGrid() {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const { stored, log } = documentOf(
        encodeBook(workbookOf({ id: 's1', name: 'One', cells: { A1: 'x' } }, { id: 's2', name: 'Two' }).content()),
    );
    await act(async () => {
        root.render(createElement(Workbook, { stored }));
    });
    await settle();
    unmount = async () => {
        unmount = async () => {};
        await act(async () => root.unmount());
        container.remove();
    };
    const input = container.querySelector<HTMLDivElement>('#sheet-rich-text-editor');
    if (!input) throw new Error('no cell editor');
    input.focus();
    const press = async (key: string, init: KeyboardEventInit = {}) => {
        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
        });
        await settle();
    };
    draws.mockClear();
    scrolls.mockClear();
    workers.keep(true);
    return { container, input, press, log };
}

const frames = () => ({ draws: draws.mock.calls.length, scrolls: scrolls.mock.calls.length });

test('an arrow that keeps the view in place paints no frame', async () => {
    const { press } = await mountGrid();
    await press('ArrowDown');
    await press('ArrowRight');
    expect(frames()).toEqual({ draws: 0, scrolls: 0 });
});

type Grid = Awaited<ReturnType<typeof mountGrid>>;

const GESTURES: [string, (grid: Grid) => Promise<void>][] = [
    [
        'a typed value',
        async ({ input, press }) => {
            await press('q');
            input.textContent = 'q';
            await press('Enter');
        },
    ],
    ['a format', ({ press }) => press('b', detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true })],
    [
        'a sheet switch',
        async ({ container }) => {
            const tab = [...container.querySelectorAll('[role="button"] span')].find(
                (span) => span.textContent === 'Two',
            );
            if (!tab?.parentElement) throw new Error('no tab');
            const tabElement = tab.parentElement;
            await act(async () => tabElement.click());
            await settle();
        },
    ],
    // Answers change no field but the rules, which take a new identity over the same answers.
    [
        'a landing of answers',
        async () => {
            await act(async () => workers.started.at(-1)?.post({ t: 'answers', id: -1, answer: null }));
            await settle();
        },
    ],
];

// happy-dom fires a scroll event when a switch sets the scroll it already has, so only the draws count here.
test.each(GESTURES)('%s paints the frame once', async (_name, gesture) => {
    await gesture(await mountGrid());
    expect(draws).toHaveBeenCalledTimes(1);
});

// The edit paints once and the worker's values once: its acknowledging posts change nothing the canvas shows.
test("a typed value and the worker's posts for it paint two frames", async () => {
    const { input, press } = await mountGrid();
    await press('q');
    input.textContent = 'q';
    await press('Enter');
    await act(async () => workers.deliver());
    await settle();
    expect(draws).toHaveBeenCalledTimes(2);
});

// A busy page runs key presses and frames before the worker's messages, so a held key would keep painting old values.
// Here a key is pressed right after a frame drew, behind the values of the edit before it.
test('a key pressed right after a draw paints with the values that already waited', async () => {
    const { input, press } = await mountGrid();
    draws.mockImplementationOnce(() => {
        const bold = detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true };
        const keydown = new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true, ...bold });
        queueMicrotask(() => {
            input.dispatchEvent(keydown);
            workers.deliver();
        });
    });
    await press('q');
    input.textContent = 'q';
    await press('Enter');
    await settle();
    expect(draws).toHaveBeenCalledTimes(2);
});

// Sizing the canvas clears it, so a resize that comes right after a draw has to paint again.
test('a resize right after a draw paints the cleared canvas', async () => {
    const { press } = await mountGrid();
    draws.mockImplementationOnce(() => queueMicrotask(() => window.dispatchEvent(new window.Event('resize'))));
    await press('b', detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true });
    await settle();
    expect(draws).toHaveBeenCalledTimes(2);
});

// A Session that loads the document again replaces the one the grid listened to. The entry it finds in the log was
// never handed to the first Session, so only the new one's book shows it.
test('a load in a new Session paints the grid with its book', async () => {
    const { log } = await mountGrid();
    workers.keep(false);
    log.push(JSON.stringify({ g: 0, now: 45_001, seed: 1, ops: [inputOp('s1', { cells: [[0, 0, { v: 'y' }]] })] }));
    await act(async () => workers.started.at(-1)?.post({ t: 'reload' }));
    await settle();
    expect(draws.mock.calls.at(-1)?.[1].book.sheet('s1')?.value(0, 0)).toBe('y');
});
