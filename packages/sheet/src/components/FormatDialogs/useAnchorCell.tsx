// The cell a format applies from: the focus cell of the last range selected, or its top-left cell without one. The
// custom format dialogs open on its format and value, and the format toolbar and menus show its look.

import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { useWorkbook } from '../../context';
import type { Literal, Sheet } from '../../engine/book/handle';
import type { Context } from '../../state';

// The book hands out one look object while a cell's look is unchanged, and one value while its value is, so a reader
// renders again only when the anchor cell's look or value does.
export function useAnchorCell(): { look: Readonly<CellAttrs>; value: Literal | null } | null {
    const look = useWorkbook((ctx) => anchorCell(ctx, (sheet, row, column) => sheet.look(row, column)));
    const value = useWorkbook((ctx) => anchorCell(ctx, (sheet, row, column) => sheet.value(row, column)));
    return look === null ? null : { look, value };
}

// What `read` reads of the anchor cell on the current sheet, or null without one.
function anchorCell<T>(ctx: Context, read: (sheet: Sheet, row: number, column: number) => T): T | null {
    const selection = ctx.selections?.at(-1);
    const row = selection?.row_focus ?? selection?.row?.[0];
    const column = selection?.column_focus ?? selection?.column?.[0];
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (row == null || column == null || !sheet) return null;
    return read(sheet, row, column);
}
