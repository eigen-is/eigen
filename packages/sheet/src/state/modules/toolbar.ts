// What the format toolbar and the Format menu do without writing a cell: the names of the alignments a cell stores, the
// format painter's source, and the link card a new link opens in. Each runs inside a setContext recipe.

import type { Context } from '../context';
import { showLinkCard } from './hyperlink';
import { hasPartMC } from './validation';

// A cell stores its alignment as the index of its name here: `ht` 0 is center, 1 left and 2 right.
export const HORIZONTAL_ALIGNS = ['center', 'left', 'right'] as const;
export const VERTICAL_ALIGNS = ['middle', 'top', 'bottom'] as const;

export function cancelPaintModel(ctx: Context) {
    // The marching ants are drawn from ctx.formulaRangeSelections, which only shows the current sheet, so a source on
    // another sheet has nothing on screen here.
    if (ctx.painterSource?.sheetId === ctx.currentSheetId) ctx.formulaRangeSelections = [];
    ctx.painterSource = undefined;
}

export function handleFormatPainter(ctx: Context) {
    if (!ctx.allowEdit) return;
    // The painter takes one range, and never one that cuts through a merge.
    const selection = ctx.selections?.length === 1 ? ctx.selections[0] : undefined;
    if (!selection || hasPartMC(ctx, selection.row[0], selection.row[1], selection.column[0], selection.column[1])) {
        return;
    }

    ctx.formulaRangeSelections = [{ row: selection.row, column: selection.column }];
    ctx.painterSource = { sheetId: ctx.currentSheetId, range: { row: selection.row, column: selection.column } };
}

export function handleLink(ctx: Context) {
    if (!ctx.allowEdit) return;
    const selection = ctx.selections?.[0];
    if (selection != null) showLinkCard(ctx, selection.row[0], selection.column[0], true);
}
