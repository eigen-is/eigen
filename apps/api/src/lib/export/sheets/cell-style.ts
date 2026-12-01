// What both writers of a workbook read, the HTML renderer and the xlsx writer: the alignment codes, the test for a
// real rotation, a sheet's rows or columns laid out as pixels by one rule with the walk that finds the track under
// one, and the search over sorted runs. They live apart from the HTML renderer so the xlsx writer, which loads alone,
// never pulls in the sanitizer behind it.

import { SHEET_DEFAULT_COL_WIDTH, SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import type { CellAttrs, LineAttrs, Span } from '@workspace/lib/sheets/ops';
import type { Sheet } from '@workspace/sheet/engine';
import { MAX_PDF_PAGE_PX } from '../weasyprint';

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

// `rt` also carries the non-numeric 'vertical' writing mode.
export function isNumericRotation(look: Readonly<CellAttrs>): look is Readonly<CellAttrs> & { rt: number } {
    return typeof look.rt === 'number' && look.rt !== 0;
}

// A sheet's rows or columns as both writers lay them out: the runs of lines that hold a key, ascending, the length of
// a line in one, a hidden one none, and the length of every other line.
export type Axis = {
    runs: readonly (readonly [Span, Readonly<LineAttrs>])[];
    length: (attrs: Readonly<LineAttrs>) => number;
    fallback: number;
};

// The editor and the import write whole pixels, and Excel's widest column is under 2,000 px, so a length shorter than
// a pixel or longer than the largest PDF page, 200 inches, is no length a sheet has: a peer can store one. A length
// like 1e-300 would take a walk to a track no count reaches.
const MIN_TRACK_PX = 1;

// The one rule from a stored length to pixels: the stored length when a sheet can have it, else the sheet's default,
// else Eigen's. The HTML's table and the xlsx's anchors walk the same pixels.
export function sheetAxis(sheet: Sheet, lines: 'rows' | 'columns'): Axis {
    const { defaultRowHeight, defaultColWidth } = sheet.fields;
    const fallback =
        lines === 'rows'
            ? (trackLength(defaultRowHeight) ?? SHEET_DEFAULT_ROW_HEIGHT)
            : (trackLength(defaultColWidth) ?? SHEET_DEFAULT_COL_WIDTH);
    return {
        runs: sheet.lines(lines),
        fallback,
        length: ({ hidden, size }) => (hidden ? 0 : (trackLength(size) ?? fallback)),
    };
}

// A stored length when a sheet can have it: what both writers lay out and the xlsx writes as a size.
export function trackLength(length: number | undefined): number | undefined {
    return length !== undefined && length >= MIN_TRACK_PX && length <= MAX_PDF_PAGE_PX ? length : undefined;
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

// The place of the first item, in items ascending by `key`, whose key is `at` or past it: items.length when there is
// none.
export function firstAtOrPast<T>(items: readonly T[], key: (item: T) => number, at: number): number {
    let low = 0;
    let high = items.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (key(items[mid]) < at) low = mid + 1;
        else high = mid;
    }
    return low;
}
