// What the format toolbar and the Format menu do without writing a cell: the cell whose look they show, the names of
// the alignments a cell stores, the format painter's source, and the link card a new link opens in. The setters run
// inside a setContext recipe.

import type { Sheet } from '../../engine/book/handle';
import type { Context } from '../context';
import { showLinkCard } from './hyperlink';
import { activeCell } from './selection';
import { hasPartMC } from './validation';

// A cell stores its alignment as the index of its name here: `ht` 0 is center, 1 left and 2 right.
export const HORIZONTAL_ALIGNS = ['center', 'left', 'right'] as const;
export const VERTICAL_ALIGNS = ['middle', 'top', 'bottom'] as const;

// What `read` reads of the cell a format applies from, the active cell on the current sheet. Null without a selection.
export function anchorCell<T>(
    ctx: Pick<Context, 'book' | 'currentSheetId' | 'selections'>,
    read: (sheet: Sheet, row: number, column: number) => T,
): T | null {
    const cell = activeCell(ctx.selections);
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!cell || !sheet) return null;
    return read(sheet, cell.row, cell.column);
}

// The book hands out one look object while a cell's look is unchanged, so a reader of it renders only when that does.
export function anchorLook(ctx: Pick<Context, 'book' | 'currentSheetId' | 'selections'>) {
    return anchorCell(ctx, (sheet, row, column) => sheet.look(row, column));
}

export function cancelFormatPainter(ctx: Context) {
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

    const { row, column, row_select, column_select } = selection;
    const range = { row, column, row_select, column_select };
    ctx.formulaRangeSelections = [range];
    ctx.painterSource = { sheetId: ctx.currentSheetId, range };
}

export function handleLink(ctx: Context) {
    if (!ctx.allowEdit) return;
    const selection = ctx.selections?.[0];
    if (selection != null) showLinkCard(ctx, selection.row[0], selection.column[0], true);
}
