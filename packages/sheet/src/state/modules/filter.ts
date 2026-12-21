// A sheet's autofilter on the grid: one range whose header row has a button on every column. The view builds the
// range's border and button rects with createFilterOptions, the canvas paints them, and the mousedown and hover
// hit tests read them through getFilterButtonAtPosition. The filter menu reads the range through shownFilterRect.

import type { Rect } from '@workspace/lib/sheets/ops';
import { intersect } from '@workspace/lib/sheets/rect';
import type { Context } from '../context';
import type { FilterOptions } from '../types';

// A column narrower than the button gets one as wide as the column, so it never reaches over its neighbor's.
const FILTER_BUTTON_WIDTH = 20;
const FILTER_BUTTON_HEIGHT = 15;

// The current sheet's filter range as border and button rects, in sheet coordinates. Every canvas pass and every
// mouse move reads them, so the view builds them once, when the range or the grid geometry changes.
export function createFilterOptions(ctx: Context) {
    ctx.filterOptions = undefined;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const rect = shownFilterRect(ctx);
    if (!ctx.allowEdit || !sheet || !rect) return;
    const [r1, c1, r2, c2] = rect;

    const bottom = ctx.visibledatarow[r2] ?? 0;
    const top = r1 === 0 ? 0 : (ctx.visibledatarow[r1 - 1] ?? 0);
    const right = ctx.visibledatacolumn[c2] ?? 0;
    const left = c1 === 0 ? 0 : (ctx.visibledatacolumn[c1 - 1] ?? 0);
    const options: FilterOptions = {
        startRow: r1,
        endRow: r2,
        startCol: c1,
        endCol: c2,
        left,
        top,
        width: right - left - 1,
        height: bottom - top - 1,
        items: [],
    };

    for (let c = c1; c <= c2; c += 1) {
        // A hidden column is zero-width, so it has no room for a button.
        if (sheet.column(c).hidden === 1) continue;

        const colStart = c === 0 ? 0 : ctx.visibledatacolumn[c - 1];
        const colEnd = ctx.visibledatacolumn[c];
        const buttonLeft = Math.max(colEnd - FILTER_BUTTON_WIDTH, colStart);
        options.items.push({ col: c, left: buttonLeft, top, width: colEnd - buttonLeft, height: FILTER_BUTTON_HEIGHT });
    }

    ctx.filterOptions = options;
}

// The current sheet's filter range as the grid shows it, now. An imported range can reach past the shown grid, which
// the buttons and the menu's scans stop at.
export function shownFilterRect(
    ctx: Pick<Context, 'book' | 'currentSheetId' | 'visibledatarow' | 'visibledatacolumn'>,
): Rect | null {
    const [filter] = ctx.book.sheet(ctx.currentSheetId)?.records('filter').values() ?? [];
    const grid: Rect = [0, 0, ctx.visibledatarow.length - 1, ctx.visibledatacolumn.length - 1];
    return filter ? intersect(filter.rect, grid) : null;
}

// x and y are freeze-corrected sheet coordinates, as the mouse handlers produce them.
export function getFilterButtonAtPosition(ctx: Context, x: number, y: number) {
    return ctx.filterOptions?.items.find(
        (item) => x >= item.left && x < item.left + item.width && y >= item.top && y < item.top + item.height,
    );
}
