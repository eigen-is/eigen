// The things a Session takes from a browser, for a test that has none: the frame its posts land in and whether the
// tab is hidden. A test runs the frames itself, so a post shows exactly when the test says.

import { afterAll, beforeAll } from 'bun:test';
import type { Context } from '../../../state/context';
import { defaultContext } from '../../../state/context';

type Frames = {
    // Runs the frames asked for so far, and the ones they ask for, until none is left.
    run: () => number;
    // Runs the frames asked for so far, as one frame of the browser, and says how many ran.
    frame: () => number;
    setHidden: (hidden: boolean) => void;
};

export function installFrames(): Frames {
    let queue: (() => void)[] = [];
    const page = { hidden: false };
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
    const frame = () => {
        const frames = queue;
        queue = [];
        for (const callback of frames) callback();
        return frames.length;
    };
    return {
        run: () => {
            let ran = 0;
            while (queue.length > 0) ran += frame();
            return ran;
        },
        frame,
        setHidden: (hidden) => {
            page.hidden = hidden;
        },
    };
}

// The view a Workbook hands a new Session.
export function blankView(): Context {
    const ref = <T>(): { current: T | null } => ({ current: null });
    return defaultContext({
        globalCache: { scrollLeft: 0, scrollTop: 0, scrollListeners: new Set(), linkCardHeld: { current: false } },
        cellInput: ref(),
        fxInput: ref(),
        canvas: ref(),
        cellArea: ref(),
        workbookContainer: ref(),
        hooks: { current: {} },
    });
}
