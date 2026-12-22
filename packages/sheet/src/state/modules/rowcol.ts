// Whether the selection starts on a hidden row or column, for the cell editors, and the notice an action on more than
// one area of the selection gives.

import type { Context } from '../context';

export const ONE_AREA_ONLY = 'Cannot perform this operation on multiple selection areas, please select a single area';

// The cell editors refuse to edit a selection that starts on a hidden row or column, a cell nobody can see.
export function isSelectionOnHiddenRowCol(ctx: Pick<Context, 'book' | 'currentSheetId' | 'selections'>): boolean {
    const selection = ctx.selections?.[0];
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!selection || !sheet) return false;
    return sheet.column(selection.column[0]).hidden === 1 || sheet.isRowOut(selection.row[0]);
}
