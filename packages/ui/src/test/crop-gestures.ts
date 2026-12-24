// Crop mode as a browser drives it and happy-dom doesn't: drags of its handles, its zoom grips and its picture, and
// pictures that load at a size of their own. Call `installHappyDom()` first.
import { afterAll } from 'bun:test';
import type { ImageSize } from '@workspace/lib/vector';

const HANDLES = ['nw', 'ne', 'sw', 'se', 'n', 's', 'w', 'e'];
export const cropHandle = (side: string) => document.querySelectorAll('.eigen-crop-handle')[HANDLES.indexOf(side)];
const zoomGrips = () => document.querySelectorAll('.eigen-crop-overlay .eigen-selection-handle');
export const zoomGrip = (corner: string) => zoomGrips()[HANDLES.indexOf(corner)];
export const cropOverlay = () => document.querySelector('[data-crop-overlay]');

export async function pointer(
    type: string,
    target: EventTarget | null | undefined,
    clientX = 0,
    clientY = 0,
    init: PointerEventInit = {},
): Promise<void> {
    const { act } = await import('react');
    // happy-dom has no pointer capture.
    HTMLElement.prototype.setPointerCapture = () => {};
    await act(async () => {
        target?.dispatchEvent(
            new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX, clientY, ...init }),
        );
    });
}

export async function drag(target: Element | null | undefined, dx: number, dy: number, drop = true): Promise<void> {
    await pointer('pointerdown', target);
    await pointer('pointermove', document, dx, dy);
    if (drop) await pointer('pointerup', document, dx, dy);
}

// The browser's own loader for the rest of the file. A size of null is a picture that fails to load.
export function loadPictures(sizeOf: (url: string) => Promise<ImageSize | null>): void {
    const page = window;
    const real = Object.getOwnPropertyDescriptor(page, 'Image');
    class LoadedImage {
        public onload = () => {};
        public onerror = () => {};
        public naturalWidth = 0;
        public naturalHeight = 0;
        public set src(url: string) {
            sizeOf(url).then((size) => {
                if (!size) return this.onerror();
                this.naturalWidth = size.width;
                this.naturalHeight = size.height;
                this.onload();
            });
        }
    }
    Object.defineProperty(page, 'Image', { configurable: true, writable: true, value: LoadedImage });
    afterAll(() => {
        if (real) Object.defineProperty(page, 'Image', real);
    });
}
