// Where a pointer is on the sheet. sheetPoint measures every mouse event of the grid and its headers from the cell
// area, whatever element received it, such as a press on a cell or a fill drag over a header. visibledatarow and
// visibledatacolumn hold each row's and column's far edge, so lineAt turns the point's sheet position into a row or a
// column, getCellRowColumn into a cell, and cellRectAt gives a cell's rectangle, a merge's included.

import { sortedIndex } from 'es-toolkit/compat';
import type { Context, GridView } from '../context';
import type { CellRect } from '../types';
import { mergeBorder, mergeOrCell } from './cell';
import type { OverlayRegionSpec } from './freeze';
import { freezeOf } from './freeze';

// viewX and viewY are relative to the cell area's top left; x and y are the sheet place under the pointer.
// In a frozen pane x and y don't follow the scroll, and a point over a header or past the grid lies outside the area.
type SheetPoint = {
    viewX: number;
    viewY: number;
    width: number;
    height: number;
    x: number;
    y: number;
    inside: boolean;
    pane: OverlayRegionSpec['pane'];
};

// A row's or a column's start and end pixel and its index.
type LineEdges = [number, number, number];

export function sheetPoint(
    ctx: Context,
    e: Pick<MouseEvent, 'clientX' | 'clientY'>,
    cellArea: HTMLElement,
): SheetPoint {
    const { left, top, width, height } = cellArea.getBoundingClientRect();
    const viewX = e.clientX - left;
    const viewY = e.clientY - top;
    const freeze = freezeOf(ctx);
    const cols = freeze?.columns;
    const rows = freeze?.rows;
    const inCols = cols != null && viewX < cols.pos;
    const inRows = rows != null && viewY < rows.pos;
    return {
        viewX,
        viewY,
        width,
        height,
        x: viewX + (inCols ? 0 : cellArea.scrollLeft),
        y: viewY + (inRows ? 0 : cellArea.scrollTop),
        inside: viewX >= 0 && viewY >= 0 && viewX < width && viewY < height,
        pane: inRows && inCols ? 'corner' : inRows ? 'rows' : inCols ? 'cols' : 'main',
    };
}

export function lineEdges(index: number, edges: readonly number[]): LineEdges {
    return [index === 0 ? 0 : edges[index - 1], edges[index], index];
}

// The row or the column at `at` px on its axis, the last one past the end.
export function lineAt(at: number, edges: readonly number[]): LineEdges {
    const index = sortedIndex(edges, at);
    return lineEdges(index >= edges.length && at > 0 ? edges.length - 1 : index, edges);
}

// The line on screen that a sheet pixel lies on, never a hidden one, and past the end the last one that shows.
export function shownLineAt(pixel: number, edges: readonly number[]): number {
    const end = edges.at(-1) ?? 0;
    let line = sortedIndex(edges, Math.min(pixel, end));
    // A hidden line ends where the one before it does.
    while (pixel < end && edges[line] <= pixel) line++;
    return line;
}

export function cellRectAt(ctx: GridView, r: number, c: number): CellRect {
    const merge = mergeBorder(ctx, r, c);
    const [top, bottom] = merge?.row ?? lineEdges(r, ctx.visibledatarow);
    const [left, right] = merge?.column ?? lineEdges(c, ctx.visibledatacolumn);
    return { top, bottom, left, right };
}

// The cell under the pointer, or none in the blank margin a scroll to the end shows past the last row or column.
export function getCellRowColumn(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement) {
    const { x, y } = sheetPoint(ctx, e, cellArea);
    if (x > (ctx.visibledatacolumn.at(-1) ?? 0) || y > (ctx.visibledatarow.at(-1) ?? 0)) return undefined;
    return cellAt(ctx, x, y);
}

// The cell at a place on the sheet, the last one past the end, and the first one of the merge it lies in.
export function cellAt(ctx: GridView, x: number, y: number): { r: number; c: number } {
    const row = lineAt(y, ctx.visibledatarow)[2];
    const column = lineAt(x, ctx.visibledatacolumn)[2];
    const [r, c] = mergeOrCell(ctx.book.sheet(ctx.currentSheetId), row, column);
    return { r, c };
}
