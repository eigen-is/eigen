// Where the hidden rows and columns are, from the book, for the cell editors and the arrow keys, and the notice an
// action on more than one area of the selection gives.

import type { Context } from '../context';

export const ONE_AREA_ONLY = 'Cannot perform this operation on multiple selection areas, please select a single area';

// The cell editors refuse to edit a selection that starts on a hidden row or column, a cell nobody can see.
export function isSelectionOnHiddenRowCol(ctx: Pick<Context, 'book' | 'currentSheetId' | 'selections'>): boolean {
    const selection = ctx.selections?.[0];
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!selection || !sheet) return false;
    return sheet.column(selection.column[0]).hidden === 1 || sheet.isRowOut(selection.row[0]);
}

// An arrow key moves the selection past a whole run of hidden rows or columns, so it lands on a visible one.
export function moveCountPastHiddenRowCol(ctx: Context, key: string): number {
    if (!ctx.selections) return 0;
    const vertical = key === 'ArrowUp' || key === 'ArrowDown';
    if (!vertical && key !== 'ArrowLeft' && key !== 'ArrowRight') return 1;
    const step = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return 1;
    const [selection] = ctx.selections;
    const lines = vertical ? ctx.visibledatarow.length : ctx.visibledatacolumn.length;
    let at = (vertical ? selection.row[0] : selection.column[0]) + step;
    let count = 1;
    while (at >= 0 && at < lines && (vertical ? sheet.isRowOut(at) : sheet.column(at).hidden === 1)) {
        count += 1;
        at += step;
    }
    return count;
}
