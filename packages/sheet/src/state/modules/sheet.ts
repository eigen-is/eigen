// The old writers of the workbook's sheet list: adding, renaming and deleting a sheet, and giving a sheet its cell
// matrix. Menus and the sheet tabs call these inside an edit's recipe, and an add, a delete or a rename applies as its
// op through applyBatch. They write the old state, which the editor no longer holds, so each is a dead button until
// the edit door replaces it. The refusal of a workbook's last shown sheet reads the book.

import { celldataToData } from '../../engine/celldata';
import { DEFAULT_SHEET_COLUMN_COUNT, DEFAULT_SHEET_ROW_COUNT, gridSize } from '../../engine/defaults';
import { normalizeSheetConfig } from '../../engine/sheet-config';
import type { RenameSheetOp } from '../../engine/sheet-name';
import { sheetNameRefusal } from '../../engine/sheet-name';
import type { Context } from '../context';
import type { Sheet } from '../types';
import { getSheetIndex, nextSheetName, renameSheetOps, sheetOrder } from '../utils';
import { changeSheet, firstVisibleSheetId } from '../view';
import { applyBatch } from './apply-ops';

// The workbook always shows one sheet, so hiding or deleting its last shown one is refused with this reason.
export function lastShownSheetRefusal(ctx: Context, id: string, action: 'hide' | 'delete') {
    if (firstVisibleSheetId(ctx, id) != null) return undefined;
    return `A workbook always shows at least one sheet. To ${action} this sheet, add a sheet or show a hidden one first.`;
}

// The add switches to the sheet it adds, unless it names the new sheet's id, as a copy does.
export function addSheet(ctx: Context, newSheetId?: string, sheetName?: string, sheetData?: Sheet) {
    if (ctx.allowEdit === false) return;
    const id = newSheetId ?? sheetData?.id ?? crypto.randomUUID();
    const sheet: Sheet = sheetData ?? {
        name: sheetName || nextSheetName(ctx.sheets),
        order: ctx.sheets.length,
        id,
        row: DEFAULT_SHEET_ROW_COUNT,
        column: DEFAULT_SHEET_COLUMN_COUNT,
        config: {},
    };
    if (sheetName !== undefined) sheet.name = sheetName;
    if (sheetData) shiftSheetOrders(ctx.sheets, sheetOrder(sheetData), 1);
    applyBatch(ctx, [{ op: 'addSheet', id, path: [], value: sheet }]);
    if (!newSheetId) changeSheet(ctx, id);
}

// A sheet's cells are stored as a sparse list but the editor works on a full matrix, so a sheet gets its matrix
// where it enters the editor. A sheet the replay gave a matrix keeps it.
export function initSheetData(sheet: Sheet) {
    if (!sheet.data) {
        const { row, column } = gridSize(sheet);
        sheet.data = celldataToData(sheet.celldata ?? [], row, column);
    }
    delete sheet.celldata;
    normalizeSheetConfig(sheet);
}

export function deleteSheet(ctx: Context, id: string) {
    if (ctx.allowEdit === false) return;
    const index = getSheetIndex(ctx, id);
    if (index == null) return;
    const refusal = lastShownSheetRefusal(ctx, id, 'delete');
    if (refusal) {
        ctx.warnDialog = refusal;
        return;
    }
    const order = sheetOrder(ctx.sheets[index]);
    applyBatch(ctx, [{ op: 'deleteSheet', id, path: [], value: { id } }]);
    shiftSheetOrders(ctx.sheets, order, -1);
}

// A sheet added at order `at` moves the sheets from there on one place, and one deleted from it the sheets past it, so
// a sheet two tabs left on the same order keeps its place. Only the author's edit moves them: the batch carries them.
export function shiftSheetOrders(sheets: Sheet[], at: number, by: 1 | -1) {
    for (const sheet of sheets) {
        const order = sheetOrder(sheet);
        if (order > at || (order === at && by > 0)) sheet.order = order + by;
    }
}

// Renames a sheet to the text its tab holds. A name it refuses puts the old text back in the tab and throws the reason,
// which the tab shows in a notice.
export function editSheetName(ctx: Context, id: string, editable: HTMLSpanElement) {
    const index = getSheetIndex(ctx, id);
    if (index == null) return;
    const { name } = ctx.sheets[index];
    const text = editable.innerText;
    if (ctx.allowEdit === false || text === name) {
        editable.innerText = name;
        return;
    }
    const refusal = sheetNameRefusal(ctx.sheets, id, text);
    if (refusal) {
        editable.innerText = name;
        throw new Error(refusal);
    }
    renameSheet(ctx, { id, name: text });
}

export function renameSheet(ctx: Context, op: RenameSheetOp) {
    applyBatch(ctx, renameSheetOps(op.id, op.name));
}
