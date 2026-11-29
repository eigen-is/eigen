// The things a Session takes from a browser, for a test that has none: the frame it computes on, the clock its time
// is read on and whether the tab is hidden. A test runs the frames itself, so a load settles exactly when the test
// says, and the clock moves only as the test says.

import { afterAll, beforeAll, spyOn } from 'bun:test';
import type { Context } from '../../../state/context';
import { defaultContext } from '../../../state/context';

type Frames = {
    // Runs the frames asked for so far, and the ones they ask for, until none is left.
    run: () => number;
    // Runs the frames asked for so far, as one frame of the browser, and says how many ran.
    frame: () => number;
    // Each read of the clock moves it on by `ms`, as if the work since the last read took that long.
    setReadCost: (ms: number) => void;
    setHidden: (hidden: boolean) => void;
};

export function installFrames(): Frames {
    let queue: ((time: number) => void)[] = [];
    let now = 0;
    let readCost = 0;
    let listeners: (() => void)[] = [];
    const page = {
        hidden: false,
        addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
        removeEventListener: (_type: string, listener: () => void) => {
            listeners = listeners.filter((held) => held !== listener);
        },
    };
    const before = {
        document: Reflect.get(globalThis, 'document'),
        requestAnimationFrame: Reflect.get(globalThis, 'requestAnimationFrame'),
        cancelAnimationFrame: Reflect.get(globalThis, 'cancelAnimationFrame'),
    };
    const clock = spyOn(performance, 'now');
    beforeAll(() => {
        clock.mockImplementation(() => {
            now += readCost;
            return now;
        });
        Object.assign(globalThis, {
            document: page,
            requestAnimationFrame: (frame: (time: number) => void) => queue.push(frame),
            cancelAnimationFrame: () => {
                queue = [];
            },
        });
    });
    afterAll(() => {
        clock.mockRestore();
        Object.assign(globalThis, before);
    });
    // Every callback of a frame gets the time the frame started, as a browser gives it.
    const frame = () => {
        const frames = queue;
        queue = [];
        const time = now;
        for (const callback of frames) callback(time);
        return frames.length;
    };
    return {
        run: () => {
            let ran = 0;
            while (queue.length > 0) ran += frame();
            return ran;
        },
        frame,
        setReadCost: (ms) => {
            readCost = ms;
        },
        setHidden: (hidden) => {
            page.hidden = hidden;
            for (const listener of listeners) listener();
        },
    };
}

// The view a Workbook hands a new Session.
export function blankView(): Context {
    const ref = <T>(): { current: T | null } => ({ current: null });
    return defaultContext({
        globalCache: { undoList: [], redoList: [], scrollLeft: 0, scrollTop: 0, scrollListeners: new Set() },
        cellInput: ref(),
        fxInput: ref(),
        canvas: ref(),
        cellArea: ref(),
        workbookContainer: ref(),
        hooks: { current: {} },
    });
}
