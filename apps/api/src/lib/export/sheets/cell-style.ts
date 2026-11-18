// What both writers of a workbook read, the HTML renderer and the xlsx writer: the alignment codes, the test for a real
// rotation, and a sheet's rows or columns laid out as pixels with the walk that finds the track under one. They live
// apart from the HTML renderer so the xlsx writer, which loads alone, never pulls in the sanitizer behind it.

import type { CellAttrs, LineAttrs, Span } from '@workspace/lib/sheets/ops';

export const HORIZONTAL_ALIGN: Record<number, 'left' | 'center' | 'right'> = {
    0: 'center',
    1: 'left',
    2: 'right',
};

export const VERTICAL_ALIGN: Record<number, 'top' | 'middle' | 'bottom'> = {
    0: 'middle',
    1: 'top',
    2: 'bottom',
};

// `rt` also carries the non-numeric 'vertical' writing mode, so a real rotation is only a number inside Excel's ±90
// range.
export function isNumericRotation(look: Readonly<CellAttrs>): look is Readonly<CellAttrs> & { rt: number } {
    return typeof look.rt === 'number' && look.rt !== 0 && look.rt >= -90 && look.rt <= 90;
}

// A sheet's rows or columns as one writer lays them out: the runs of lines that hold a key, ascending, the length of
// a line in one, a hidden one none, and the length of every other line.
export type Axis = {
    runs: readonly (readonly [Span, Readonly<LineAttrs>])[];
    length: (attrs: Readonly<LineAttrs>) => number;
    fallback: number;
};

// The axis whose lines are `sizeOf` their stored size, the fallback where that is undefined, a hidden one none.
export function axisOf(
    runs: Axis['runs'],
    fallback: number,
    sizeOf: (stored: number | undefined) => number | undefined,
): Axis {
    return { runs, fallback, length: ({ hidden, size }) => (hidden ? 0 : (sizeOf(size) ?? fallback)) };
}

// The track `px` falls in, at most `last`, which takes the rest, and the pixels before it. Every line of a run is one
// length, so the walk divides, never steps over the lines. A hidden line holds no pixel unless the pixel lies before it.
export function trackAt({ runs, length, fallback }: Axis, px: number, last: number): { index: number; start: number } {
    let index = 0;
    let start = 0;
    // Passes up to `count` lines of `size`, whole when the pixel lies at or past their end. A box turned past A1 can
    // start a few ulps before 0.
    const pass = (count: number, size: number) => {
        const room = Math.min(count, last - index);
        const fit = size === 0 ? (start > px ? 0 : room) : Math.floor(Math.max(0, px - start) / size);
        const passed = Math.min(room, fit);
        index += passed;
        start += passed * size;
        return passed === count;
    };
    for (const [[first, end], attrs] of runs) {
        if (first > last) break;
        if (!pass(first - index, fallback) || !pass(Math.min(end, last) - first + 1, length(attrs))) {
            return { index, start };
        }
    }
    pass(last - index, fallback);
    return { index, start };
}
