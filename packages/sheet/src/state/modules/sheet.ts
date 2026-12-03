// The refusal of a workbook's last shown sheet: the workbook always shows one sheet, so hiding or deleting the last one
// it shows is refused with the reason this gives. It reads the book.

import type { Context } from '../context';
import { firstVisibleSheetId } from '../view';

export function lastShownSheetRefusal(ctx: Context, id: string, action: 'hide' | 'delete') {
    if (firstVisibleSheetId(ctx, id) != null) return undefined;
    return `A workbook always shows at least one sheet. To ${action} this sheet, add a sheet or show a hidden one first.`;
}
