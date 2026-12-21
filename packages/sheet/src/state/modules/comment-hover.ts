// Which comment card the pointer rests on in the grid, and where that cell is on the screen, for the hover card the
// host floats beside it, and whether a cell holds a comment at all, for the menus. The grid's mouse move asks on every
// frame. A cell is under the pointer only over the grid's own surface: an image or a chart hides it, while the
// selection's handles do not. A cell whose link card is open shows that card alone, as the comment card would cover it.

import type { CommentHoverTarget } from '@workspace/lib/types/comments';
import type { Context } from '../context';
import { mergeBorder } from './cell';
import { getCellRowColumn } from './hyperlink';
import { colLocationByIndex, rowLocationByIndex, sheetPoint } from './location';

const CELL_SURFACE = '.sheet-cell-table, .sheet-cs-draghandle, .sheet-cs-fillhandle';

// Whether a cell of the current sheet holds a comment, for the menus that offer to edit or delete it.
export function hasComment(ctx: Pick<Context, 'book' | 'currentSheetId'>, r: number, c: number): boolean {
    return (ctx.book.sheet(ctx.currentSheetId)?.comments(r, c).length ?? 0) > 0;
}

export function commentHoverAt(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement): CommentHoverTarget | null {
    if (ctx.selectionActive || ctx.scrolling || ctx.editingCellPosition.length > 0) return null;
    if (!(e.target instanceof Element) || !e.target.closest(CELL_SURFACE)) return null;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const cell = getCellRowColumn(ctx, e, cellArea);
    if (!sheet || !cell) return null;
    const { r, c } = cell;
    const { linkCard } = ctx;
    if (linkCard?.sheetId === ctx.currentSheetId && linkCard.r === r && linkCard.c === c) return null;
    const cardId = sheet.comments(r, c)[0];
    if (!cardId || !ctx.commentCards?.[cardId]) return null;

    // By index, as a merge's first bound from mergeBorder sits a pixel above its row.
    const merged = mergeBorder(ctx, r, c);
    const [left] = colLocationByIndex(c, ctx.visibledatacolumn);
    const [top] = rowLocationByIndex(r, ctx.visibledatarow);
    const right = ctx.visibledatacolumn[merged?.column[3] ?? c];
    const bottom = ctx.visibledatarow[merged?.row[3] ?? r];
    const { x, y } = sheetPoint(ctx, e, cellArea);
    return { cardId, rect: new DOMRect(left + e.clientX - x, top + e.clientY - y, right - left, bottom - top) };
}
