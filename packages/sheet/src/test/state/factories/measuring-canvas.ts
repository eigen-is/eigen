// happy-dom's canvas has no 2D context, so a commit in a test measures nothing. This gives every canvas, until the test
// file ends, a context with fixed glyph boxes, so the row height a test reads comes out of the real layout. The context
// must return real bounding boxes, because the text measure reads them for a line's height.

import { afterAll } from 'bun:test';
import type { Window } from 'happy-dom';

export function stubMeasuringCanvas(window: Window, ascent = 8, descent = 3) {
    const context = {
        font: '11px Arial',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        save: () => {},
        restore: () => {},
        measureText: (text: string) => ({
            width: text.length * 7,
            actualBoundingBoxAscent: ascent,
            actualBoundingBoxDescent: descent,
        }),
    };
    // happy-dom's classes are shared by every window of the process, so the stub goes again when the test file ends.
    const prototype = window.HTMLCanvasElement.prototype;
    const original = Object.getOwnPropertyDescriptor(prototype, 'getContext');
    Object.defineProperty(prototype, 'getContext', { configurable: true, value: () => context });
    afterAll(() => {
        if (original) Object.defineProperty(prototype, 'getContext', original);
        else Reflect.deleteProperty(prototype, 'getContext');
    });
}
