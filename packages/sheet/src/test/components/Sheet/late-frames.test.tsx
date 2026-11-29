// A frame that ran out of time for its formula rules says so, and the grid draws the frame whole again on the next
// one, until a frame is on time. Nothing is queued: each frame finds what is left itself. The rules ask until the
// frame's work time from the frame's start is used, whatever ran before them. A grid whose surface is hidden draws
// nothing and so asks nothing, and goes on when it shows again.

import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { stored } from '../../state/factories/stored';

const window = installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');
const frameModule = await import('../../../state/render/frame');
const { FRAME_WORK_MS } = await import('../../../state/modules/condition-format');

Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { ready: Promise.resolve(), [Symbol.iterator]: () => [][Symbol.iterator]() },
});

// happy-dom lays nothing out, so the test says how large the grid's surface is: 0 is a hidden one. Every happy-dom
// window shares one HTMLElement class, so the stubs and spies are undone after this file.
let size = 600;
const elementPrototype = window.HTMLElement.prototype;
const realSizes = new Map<string, PropertyDescriptor | undefined>();
for (const key of ['clientWidth', 'clientHeight']) {
    realSizes.set(key, Object.getOwnPropertyDescriptor(elementPrototype, key));
    Object.defineProperty(elementPrototype, key, { configurable: true, get: () => size });
}

// The frames still to be late: each whole draw takes one. `untils` lists when each draw's rules were to stop.
let lateFrames = 0;
const untils: number[] = [];
const draws = spyOn(frameModule, 'drawFrame').mockImplementation((_canvas, _ctx, _scroll, _freeze, rules) => {
    untils.push(rules.until);
    rules.late = lateFrames > 0;
    lateFrames = Math.max(0, lateFrames - 1);
});
const scrolls = spyOn(frameModule, 'scrollFrame').mockImplementation(() => true);

afterAll(() => {
    for (const [key, descriptor] of realSizes) {
        if (descriptor) Object.defineProperty(elementPrototype, key, descriptor);
        else Reflect.deleteProperty(elementPrototype, key);
    }
    draws.mockRestore();
    scrolls.mockRestore();
});

// The frames the grid asked for, which the test runs one at a time as a browser does, each at its start time.
let frames = new Map<number, (time: number) => void>();
let frameTime = 0;
let lastFrame = 0;
const realFrames = {
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
};
Object.assign(globalThis, {
    requestAnimationFrame: (frame: (time: number) => void) => {
        lastFrame += 1;
        frames.set(lastFrame, frame);
        return lastFrame;
    },
    cancelAnimationFrame: (id: number) => void frames.delete(id),
});
afterAll(() => {
    Object.assign(globalThis, realFrames);
});

async function runFrame() {
    await act(async () => {
        const due = [...frames.values()];
        frames = new Map();
        for (const frame of due) frame(frameTime);
    });
}

// Runs frames until the grid asks for no more, and returns how many it took.
async function settle() {
    let ran = 0;
    for (; frames.size > 0 && ran < 100; ran += 1) await runFrame();
    return ran;
}

const resized = () => act(async () => void window.dispatchEvent(new window.Event('resize')));

let unmount = async () => {};
afterEach(async () => {
    await unmount();
    size = 600;
    lateFrames = 0;
});

async function mountGrid() {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(
            createElement(Workbook, {
                ...stored([{ id: 's1', name: 'One', order: 0, row: 20, column: 5, celldata: [], config: {} }]),
            }),
        );
    });
    await settle();
    draws.mockClear();
    scrolls.mockClear();
    unmount = async () => {
        unmount = async () => {};
        await act(async () => root.unmount());
        container.remove();
    };
}

test('a late frame is drawn whole again on each next frame, until one is on time', async () => {
    await mountGrid();
    lateFrames = 3;
    await resized();
    expect(await settle()).toBe(4);
    expect(draws).toHaveBeenCalledTimes(4);
    expect(scrolls).not.toHaveBeenCalled();
});

test("a frame's rules ask until its work time from the frame's start, not from the draw's", async () => {
    await mountGrid();
    untils.length = 0;
    frameTime = 5_000;
    await resized();
    await runFrame();
    expect(untils).toEqual([5_000 + FRAME_WORK_MS]);
});

test('a frame on time asks for no other', async () => {
    await mountGrid();
    await resized();
    expect(await settle()).toBe(1);
    expect(draws).toHaveBeenCalledTimes(1);
});

test('a late frame asks for one frame, and a change of the view meanwhile for no second one', async () => {
    await mountGrid();
    lateFrames = 2;
    await resized();
    await runFrame();
    expect(frames.size).toBe(1);
    await resized();
    expect(frames.size).toBe(1);
    expect(await settle()).toBe(2);
    expect(draws).toHaveBeenCalledTimes(3);
});

test('a hidden surface draws no frame, late or not, and the grid goes on when it shows again', async () => {
    await mountGrid();
    lateFrames = 2;
    await resized();
    await runFrame();
    expect(draws).toHaveBeenCalledTimes(1);
    size = 0;
    await resized();
    expect(await settle()).toBe(1);
    expect(draws).toHaveBeenCalledTimes(1);

    size = 600;
    await resized();
    expect(await settle()).toBe(2);
    expect(draws).toHaveBeenCalledTimes(3);
});

test('a grid that is gone draws no late frame', async () => {
    await mountGrid();
    lateFrames = 5;
    await resized();
    await runFrame();
    await runFrame();
    await unmount();
    expect(frames.size).toBe(0);
    expect(draws).toHaveBeenCalledTimes(2);
});
