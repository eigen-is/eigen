// The sheet calls on the workbook's context, such as hiding, copying or ordering a sheet from its tab. Each writes the
// context it is given, so a caller runs it inside an edit's recipe.

import type { CellRangeRef } from '@workspace/lib/types/chart';
import { cloneDeep, sortBy } from 'es-toolkit/compat';
import { mapChartRefs } from '../../engine/chart-data';
import { copySheetName } from '../../engine/sheet-name';
import type { Context } from '../context';
import { addSheet, lastShownSheetRefusal } from '../modules';
import { getSheetIndex, sheetOrder } from '../utils';
import { settleCurrentSheet } from '../view';

export function hideSheet(ctx: Context, sheetId: string) {
    if (ctx.allowEdit === false) return;
    const index = getSheetIndex(ctx, sheetId);
    if (index == null) return;
    const refusal = lastShownSheetRefusal(ctx, sheetId, 'hide');
    if (refusal) {
        ctx.warnDialog = refusal;
        return;
    }
    ctx.sheets[index].hide = 1;
    settleCurrentSheet(ctx);
}

export function showSheet(ctx: Context, sheetId: string) {
    if (ctx.allowEdit === false) return;
    const index = getSheetIndex(ctx, sheetId);
    if (index == null) return;
    ctx.sheets[index].hide = undefined;
}

export function copySheet(ctx: Context, sheetId: string) {
    if (ctx.allowEdit === false) return;
    const index = getSheetIndex(ctx, sheetId);
    if (index == null) return;
    const source = ctx.sheets[index];
    const order = sheetOrder(source) + 1;
    const sheetName = copySheetName(
        source.name,
        ctx.sheets.map((sheet) => sheet.name),
    );
    const sheetData = cloneDeep(source);
    const copyId = crypto.randomUUID();
    sheetData.id = copyId;
    // A copy starts without comments, as a duplicated canvas element does: a card stays on the cells it was put on.
    for (const row of sheetData.data ?? []) {
        for (const cell of row) delete cell?.commentCardIds;
    }
    // A copy's images and charts take fresh ids, and its charts read the copy where they read the sheet copied, as
    // in Excel and Google.
    const toCopy = (ref: CellRangeRef) => (ref.sheetId === sheetId ? { ...ref, sheetId: copyId } : ref);
    const withFreshId = <T extends { id: string }>(object: T): [string, T] => {
        const id = crypto.randomUUID();
        return [id, { ...object, id }];
    };
    sheetData.images = Object.fromEntries(Object.values(sheetData.images ?? {}).map(withFreshId));
    sheetData.charts = Object.fromEntries(
        Object.values(sheetData.charts ?? {}).map((chart) => withFreshId(mapChartRefs(chart, toCopy))),
    );
    addSheet(ctx, copyId, sheetName, sheetData);
    setSheetOrder(ctx, { [copyId]: order });
}

// Sets the given sheets' orders and renumbers every sheet from 0, so the tab strip and the sheet list agree.
export function setSheetOrder(ctx: Context, orderList: Record<string, number>) {
    for (const sheet of ctx.sheets) {
        if (sheet.id in orderList) sheet.order = orderList[sheet.id];
    }
    for (const [i, sheet] of sortBy(ctx.sheets, ['order']).entries()) {
        sheet.order = i;
    }
}
