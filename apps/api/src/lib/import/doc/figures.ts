// A document file's picture as the doc sizes it, from the size the file draws it at. The document readers call it for
// each picture they bring in.

import type { FigureAttrs } from '@workspace/lib/docs/eigendoc';
import { fitFrame } from '@workspace/lib/docs/eigendoc';

// A picture whose size the file leaves out takes its own once it loads.
export const UNSIZED: Pick<FigureAttrs, 'width' | 'height'> = { width: null, height: null };

// A picture's size in px off the size the file draws it at, stretched or not, fitted to `columnPx` and the largest paper
// in its own shape.
export function pictureSize(
    width: number,
    height: number | null,
    columnPx: number,
): Pick<FigureAttrs, 'width' | 'height'> {
    const fitted = fitFrame({ width, height: height ?? 1 }, columnPx);
    return {
        width: Math.min(columnPx, Math.max(1, Math.round(fitted.width))),
        height: height ? Math.max(1, Math.round(fitted.height)) : null,
    };
}
