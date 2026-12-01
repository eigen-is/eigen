// Where the canvas painter's rows and columns land: which indexes a view shows and each cell's edges, in canvas space,
// the sheet's coordinate minus the scroll. The context's visibledatarow and visibledatacolumn hold each row's bottom
// and each column's right edge, summed from the start.

import { sortedIndex } from 'es-toolkit/compat';

// A 1px canvas stroke lands crisp only when centered on a half pixel, so every grid and border line shifts by this.
export const HALF_PIXEL = 0.5;

// A cell's fill against its raw edges, as left, top, width and height: it starts a pixel to the left and ends a pixel
// higher.
export const BORDER_FIX = [-1, 0, 0, -1] as const;

// The indexes of the cells the view touches; the end clamps to the last index.
export function mainVisibleRange(
    positions: readonly number[],
    scrollPos: number,
    drawSize: number,
): { start: number; end: number } {
    const start = sortedIndex(positions, scrollPos);
    let end = sortedIndex(positions, scrollPos + drawSize);
    if (end >= positions.length) {
        end = positions.length - 1;
    }
    return { start, end };
}

// As mainVisibleRange, but the end stays at positions.length when the view reaches past the last index: the headers'
// last turn reads an undefined edge and draws nothing.
export function headerVisibleRange(
    positions: readonly number[],
    scrollPos: number,
    drawSize: number,
): { start: number; end: number } {
    return {
        start: sortedIndex(positions, scrollPos),
        end: sortedIndex(positions, scrollPos + drawSize),
    };
}

export function colStartX(visibledatacolumn: readonly number[], c: number, scrollWidth: number): number {
    return c === 0 ? -scrollWidth : visibledatacolumn[c - 1] - scrollWidth;
}

export function colEndX(visibledatacolumn: readonly number[], c: number, scrollWidth: number): number {
    return visibledatacolumn[c] - scrollWidth;
}

// A row's top lies a pixel above the edge before it, where a column's left lies on it; the painters' offsets are tuned
// to that.
export function rowStartY(visibledatarow: readonly number[], r: number, scrollHeight: number): number {
    return r === 0 ? -scrollHeight - 1 : visibledatarow[r - 1] - scrollHeight - 1;
}

export function rowEndY(visibledatarow: readonly number[], r: number, scrollHeight: number): number {
    return visibledatarow[r] - scrollHeight;
}

// A sheet coordinate in the canvas space the cells use, one pixel up and left: the scroll taken off, the header's
// offset added.
export function sheetToCanvasX(x: number, scrollWidth: number, offsetLeft: number): number {
    return x - scrollWidth + offsetLeft - 1;
}

export function sheetToCanvasY(y: number, scrollHeight: number, offsetTop: number): number {
    return y - scrollHeight + offsetTop - 1;
}
