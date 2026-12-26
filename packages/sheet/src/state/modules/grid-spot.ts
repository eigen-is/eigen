// A place on the open sheet that windows of other sizes find again, for following someone in a workbook: the cell in the
// corner past the frozen panes, and the thing under the mouse. It names a line and a part of it, never pixels, and the
// headers are line -1. The Workbook's API reads both here, finds where another person's mouse is on this grid, and works
// out how far the cell area scrolls to show their corner.

import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import { SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import type { Point } from '@workspace/lib/vector';
import { clamp, round4, scrollToShow } from '@workspace/lib/vector';
import type { Context } from '../context';
import type { GlobalCache } from '../types';
import { freezeOf } from './freeze';
import { cellRectAt, sheetPoint, shownLineAt } from './location';

// A part counts from the line's start and 1 is its end. Past the last line it goes on.
export type GridSpot = { sheetId: string; row: number; rowPart: number; column: number; columnPart: number };

// What a smaller window keeps in view: a selected cell, with its merge, or the mouse.
export type Kept = GridSpot | { r: number; c: number };

type Scroll = Pick<GlobalCache, 'scrollLeft' | 'scrollTop'>;
// Of the cell area, without its scrollbars.
type Size = Pick<HTMLElement, 'clientWidth' | 'clientHeight'>;
type LinePlace = { line: number; part: number };
// What to keep in view along an axis: the spot itself, and the cell around it.
type Extent = { line: number; at: number; from?: number; to?: number };
type Axis = {
    edges: readonly number[];
    // The count of frozen lines, and the pixels they take.
    frozen: number;
    band: number;
    header: number;
};

// The line a header counts as, which a mouse can be on and a corner can't.
export const HEADER_LINE = -1;
// The overlay lays its headers out this much smaller than the canvas draws them.
export const HEADER_INSET = 1.5;
const UNFROZEN = { boundary: 0, pos: 0 };

function axesOf(ctx: Context): { rows: Axis; columns: Axis } {
    const freeze = freezeOf(ctx);
    const rows = freeze?.rows ?? UNFROZEN;
    const columns = freeze?.columns ?? UNFROZEN;
    return {
        rows: {
            edges: ctx.visibledatarow,
            frozen: rows.boundary,
            band: rows.pos,
            header: SHEET_COLUMN_HEADER_HEIGHT - HEADER_INSET,
        },
        columns: {
            edges: ctx.visibledatacolumn,
            frozen: columns.boundary,
            band: columns.pos,
            header: SHEET_ROW_HEADER_WIDTH - HEADER_INSET,
        },
    };
}

function placeAt({ edges }: Axis, pixel: number): LinePlace {
    const line = shownLineAt(pixel, edges);
    const start = edges[line - 1] ?? 0;
    return { line, part: round4((pixel - start) / (edges[line] - start || 1)) };
}

// Undefined for a line past the ones laid out.
function pixelOf({ edges }: Axis, line: number, part: number): number | undefined {
    if (line >= edges.length) return undefined;
    const start = edges[line - 1] ?? 0;
    return start + part * (edges[line] - start);
}

const spotOf = (ctx: Context, row: LinePlace, column: LinePlace): GridSpot => ({
    sheetId: ctx.currentSheetId,
    row: row.line,
    rowPart: row.part,
    column: column.line,
    columnPart: column.part,
});

export function cornerSpot(ctx: Context, { scrollLeft, scrollTop }: Scroll): GridSpot {
    const { rows, columns } = axesOf(ctx);
    return spotOf(ctx, placeAt(rows, rows.band + scrollTop), placeAt(columns, columns.band + scrollLeft));
}

export function spotAt(
    ctx: Context,
    pointer: Pick<MouseEvent, 'clientX' | 'clientY'>,
    cellArea: HTMLElement,
): GridSpot {
    const { viewX, viewY, x, y } = sheetPoint(ctx, pointer, cellArea);
    const { rows, columns } = axesOf(ctx);
    const at = (axis: Axis, view: number, pixel: number) =>
        view < 0 ? { line: HEADER_LINE, part: round4(1 + view / axis.header) } : placeAt(axis, pixel);
    return spotOf(ctx, at(rows, viewY, y), at(columns, viewX, x));
}

// Where a spot of the open sheet shows, in pixels from the corner of the headers. Null while it is off this screen, such
// as scrolled away under a frozen pane.
export function spotPoint(
    ctx: Context,
    spot: GridSpot,
    scroll: Scroll,
    { clientWidth, clientHeight }: Size,
): Point | null {
    const { rows, columns } = axesOf(ctx);
    const at = (axis: Axis, line: number, part: number, scrolled: number, size: number) => {
        if (line === HEADER_LINE) return part * axis.header;
        const pixel = pixelOf(axis, line, part);
        if (pixel === undefined) return null;
        const view = line < axis.frozen ? pixel : pixel - scrolled;
        return view > size || (line >= axis.frozen && view < axis.band) ? null : axis.header + view;
    };
    const x = at(columns, spot.column, spot.columnPart, scroll.scrollLeft, clientWidth);
    const y = at(rows, spot.row, spot.rowPart, scroll.scrollTop, clientHeight);
    return x === null || y === null ? null : { x, y };
}

// The row and column the grid is laid out to before `cornerScroll` can place a corner: a screen past it, or the cell
// area could not scroll that far. Null when they are there.
export function linesToReach(
    ctx: Context,
    corner: GridSpot,
    kept: Kept | null,
): { row: number; column: number } | null {
    const [keptRow, keptColumn] = kept === null ? [0, 0] : 'r' in kept ? [kept.r, kept.c] : [kept.row, kept.column];
    const row = Math.max(corner.row + Math.ceil(ctx.cellmainHeight / ctx.defaultrowlen), keptRow);
    const column = Math.max(corner.column + Math.ceil(ctx.cellmainWidth / ctx.defaultcollen), keptColumn);
    const reach = { row: Math.min(row, GRID_ROWS - 1), column: Math.min(column, GRID_COLUMNS - 1) };
    return reach.row < ctx.visibledatarow.length && reach.column < ctx.visibledatacolumn.length ? null : reach;
}

// How far the cell area scrolls to have `corner` in its corner, or further where only that shows `kept`, and never past
// its end.
export function cornerScroll(
    ctx: Context,
    corner: GridSpot,
    kept: Kept | null,
    { clientWidth, clientHeight }: Size,
): { left: number; top: number } {
    const { rows, columns } = axesOf(ctx);
    const shown = kept && extentOf(ctx, rows, columns, kept);
    const scroll = (axis: Axis, line: number, part: number, keep: Extent | undefined, size: number, length: number) => {
        const start = pixelOf(axis, line, part) ?? 0;
        // A header and a frozen line show wherever the area is scrolled.
        const moves = keep && keep.line >= axis.frozen;
        const to = moves ? scrollToShow(start, size - axis.band, keep.at, keep.from, keep.to) : start;
        // The browser drops the part of a screen's pixel, and the rounded part of a line can lie just short of one.
        const whole = Math.round((to - axis.band) * ctx.devicePixelRatio) / ctx.devicePixelRatio;
        return clamp(whole, 0, Math.max(length - size, 0));
    };
    return {
        left: scroll(columns, corner.column, corner.columnPart, shown?.column, clientWidth, ctx.ch_width),
        top: scroll(rows, corner.row, corner.rowPart, shown?.row, clientHeight, ctx.rh_height),
    };
}

function extentOf(ctx: Context, rows: Axis, columns: Axis, kept: Kept): { row: Extent; column: Extent } {
    const cell = 'r' in kept ? cellRectAt(ctx, kept.r, kept.c) : undefined;
    const spot = 'r' in kept ? { row: kept.r, rowPart: 0, column: kept.c, columnPart: 0 } : kept;
    const extent = (axis: Axis, line: number, part: number, from?: number, to?: number) => ({
        line,
        at: pixelOf(axis, line, part) ?? 0,
        from,
        to,
    });
    return {
        row: extent(rows, spot.row, spot.rowPart, cell?.top, cell?.bottom),
        column: extent(columns, spot.column, spot.columnPart, cell?.left, cell?.right),
    };
}
