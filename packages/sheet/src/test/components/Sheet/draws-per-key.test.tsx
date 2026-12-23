// The canvas paints a frame only when something it shows changed: an arrow that keeps the view in place paints none, an
// edit paints its cells into the frame drawn before, once, and the worker's answer that repeats them paints nothing. A
// sheet switch, a resize and a new Session draw the frame whole. The worker's posts are kept back until a test delivers
// them.

import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { ContextType } from 'react';
import { inputOp, workbookOf } from '../../book';
import { documentOf } from '../../document';
import { workers } from '../../workers';

const window = installHappyDom();

const { act, createElement, useContext } = await import('react');
const { createRoot } = await import('react-dom/client');
const { detectPlatform } = await import('@tanstack/react-hotkeys');
const { Workbook } = await import('../../../components/Workbook');
const { WorkbookContext } = await import('../../../context');
const { freeze } = await import('../../../state/writers/layout');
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
const patches = spyOn(frameModule, 'patchFrame').mockImplementation(() => true);

afterAll(() => {
    for (const [key, descriptor] of realSizes) {
        if (descriptor) Object.defineProperty(elementPrototype, key, descriptor);
        else Reflect.deleteProperty(elementPrototype, key);
    }
    draws.mockRestore();
    patches.mockRestore();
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

// The mounted Workbook's way to write, for an edit no key makes.
let setContext: ContextType<typeof WorkbookContext>['setContext'] = () => {};
function Held() {
    setContext = useContext(WorkbookContext).setContext;
    return null;
}

async function mountGrid() {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const { stored, log } = documentOf(
        encodeBook(workbookOf({ id: 's1', name: 'One', cells: { A1: 'x' } }, { id: 's2', name: 'Two' }).content()),
    );
    await act(async () => {
        root.render(createElement(Workbook, { stored, rightSlot: createElement(Held) }));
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
    const edit = async (write: Parameters<typeof setContext>[0]) => {
        await act(async () => setContext(write));
        await settle();
    };
    draws.mockClear();
    patches.mockClear();
    workers.keep(true);
    return { container, input, press, log, edit };
}

// How the frames were painted, and the cells the last patch was told of.
const frames = () => ({ draws: draws.mock.calls.length, patches: patches.mock.calls.length });

test('an arrow that keeps the view in place paints no frame', async () => {
    const { press } = await mountGrid();
    await press('ArrowDown');
    await press('ArrowRight');
    expect(frames()).toEqual({ draws: 0, patches: 0 });
});

const mod = detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true };

type Grid = Awaited<ReturnType<typeof mountGrid>>;

const type = async ({ input, press }: Grid, text: string) => {
    await press('q');
    input.textContent = text;
    await press('Enter');
};
const deliver = async () => {
    await act(async () => workers.deliver());
    await settle();
};
const patched = () => patches.mock.calls.at(-1)?.[6];

const EDITS: [string, (grid: Grid) => Promise<void>][] = [
    ['a typed value', (grid) => type(grid, 'q')],
    ['a format', ({ press }) => press('b', mod)],
];

test.each(EDITS)('%s paints its cell once, and nothing when the worker repeats it', async (_name, edit) => {
    await edit(await mountGrid());
    expect(frames()).toEqual({ draws: 0, patches: 1 });
    expect(patched()).toEqual([['s1', [0, 0, 0, 0]]]);
    await deliver();
    expect(frames()).toEqual({ draws: 0, patches: 1 });
});

// The tab shows a formula it wrote as blank until the worker has computed it.
test("a typed formula paints twice: the edit, and the worker's value for it", async () => {
    await type(await mountGrid(), '=1+1');
    expect(frames()).toEqual({ draws: 0, patches: 1 });
    await deliver();
    expect(frames()).toEqual({ draws: 0, patches: 2 });
    expect(patched()).toEqual([['s1', [0, 0, 0, 0]]]);
});

// happy-dom fires a scroll event when a switch sets the scroll it already has, so only the draws count here.
test('a sheet switch draws the frame whole, once', async () => {
    const { container } = await mountGrid();
    const tab = [...container.querySelectorAll('[role="button"] span')].find((span) => span.textContent === 'Two');
    if (!tab?.parentElement) throw new Error('no tab');
    const tabElement = tab.parentElement;
    await act(async () => tabElement.click());
    await settle();
    expect(draws).toHaveBeenCalledTimes(1);
});

// A freeze moves the panes, so no pixel of the frame before has its place.
test('a new freeze draws the frame whole, once', async () => {
    const { edit } = await mountGrid();
    await edit((ctx, apply) => freeze(ctx, apply, { rows: 2 }));
    expect(frames()).toEqual({ draws: 1, patches: 0 });
});

test('an answer nobody asked for paints nothing', async () => {
    await mountGrid();
    await act(async () => workers.started.at(-1)?.post({ t: 'answers', id: -1, answer: null }));
    await settle();
    expect(frames()).toEqual({ draws: 0, patches: 0 });
});

// A busy page runs key presses and frames before the worker's messages, so a held key would keep painting old values.
// Here a key is pressed right after a frame painted, behind the values of the edit before it.
test('a key pressed right after a paint paints with the values that already waited', async () => {
    const grid = await mountGrid();
    patches.mockImplementationOnce(() => {
        const keydown = new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true, ...mod });
        queueMicrotask(() => {
            grid.input.dispatchEvent(keydown);
            workers.deliver();
        });
        return true;
    });
    await type(grid, '=1+1');
    await settle();
    expect(frames()).toEqual({ draws: 0, patches: 2 });
    // Both the bold cell under the cursor and the value above it, as each version since the paint adds its cells.
    expect(patched()).toEqual(
        expect.arrayContaining([
            ['s1', [0, 0, 0, 0]],
            ['s1', [1, 0, 1, 0]],
        ]),
    );
});

test('a patch the painter refuses is drawn whole', async () => {
    const { press } = await mountGrid();
    patches.mockImplementationOnce(() => false);
    await press('b', mod);
    expect(frames()).toEqual({ draws: 1, patches: 1 });
});

// Sizing the canvas clears it, so a resize that comes right after a draw has to paint again.
test('a resize right after a draw paints the cleared canvas', async () => {
    const { press } = await mountGrid();
    patches.mockImplementationOnce(() => {
        queueMicrotask(() => window.dispatchEvent(new window.Event('resize')));
        return true;
    });
    await press('b', mod);
    await settle();
    expect(frames()).toEqual({ draws: 1, patches: 1 });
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

// A tab in the background draws no frame, so the one an edit booked there still waits when a restore replaces the Session.
test('a frame that waited for the Session before paints the book of the new one', async () => {
    const { input, log } = await mountGrid();
    workers.keep(false);
    log.push(JSON.stringify({ g: 0, now: 45_001, seed: 1, ops: [inputOp('s1', { cells: [[0, 0, { v: 'y' }]] })] }));
    await act(async () => {
        const bold = detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true };
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true, ...bold }));
        workers.started.at(-1)?.post({ t: 'reload' });
    });
    await settle();
    expect(draws.mock.calls.at(-1)?.[1].book.sheet('s1')?.value(0, 0)).toBe('y');
});
