// The two things a Session takes from a browser, for a test that has none: the frame it computes on and whether the
// tab is hidden. A test runs the frames itself, so a load settles exactly when the test says.

import { afterAll, beforeAll } from 'bun:test';
import type { Context } from '../../../state/context';
import { defaultContext } from '../../../state/context';

type Frames = {
    // Runs the frames asked for so far, and the ones they ask for, until none is left.
    run: () => number;
    setHidden: (hidden: boolean) => void;
};

export function installFrames(): Frames {
    let queue: (() => void)[] = [];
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
    beforeAll(() => {
        Object.assign(globalThis, {
            document: page,
            requestAnimationFrame: (frame: () => void) => queue.push(frame),
            cancelAnimationFrame: () => {
                queue = [];
            },
        });
    });
    afterAll(() => {
        Object.assign(globalThis, before);
    });
    return {
        run: () => {
            let ran = 0;
            while (queue.length > 0) {
                const frames = queue;
                queue = [];
                for (const frame of frames) frame();
                ran += frames.length;
            }
            return ran;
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
