// The drawMain cell phases: renderCells draws the cells in view over their fills, row by row, then each merge among them
// whole, over the cells it covers.

import type { CellAttrs, Rect } from '@workspace/lib/sheets/ops';
import { checkCF } from '../modules/condition-format';
import { textPartsAt } from './cell-text';
import { cellRender, nullCellRender } from './cells';
import { fillRange } from './fills';
import { colEndX, colStartX, rowEndY, rowStartY } from './geometry';
import type { RenderPass } from './types';

export function renderCells(pass: RenderPass) {
    const { sheetCtx, sheet, mergeAt, lookAt, rowStart, rowEnd, colStart, colEnd, scrollWidth, scrollHeight } = pass;
    // The columns that show and where each lies, the same for every row.
    const columns: { c: number; startX: number; endX: number }[] = [];
    for (let c = colStart; c <= colEnd; c += 1) {
        if (sheet.column(c).hidden) continue;
        const startX = colStartX(sheetCtx.visibledatacolumn, c, scrollWidth);
        columns.push({ c, startX, endX: colEndX(sheetCtx.visibledatacolumn, c, scrollWidth) });
    }

    // The merges with a cell that shows.
    const merges = new Set<Rect>();
    for (let r = rowStart; r <= rowEnd; r += 1) {
        if (sheet.isRowOut(r)) continue;
        const startY = rowStartY(sheetCtx.visibledatarow, r, scrollHeight);
        const endY = rowEndY(sheetCtx.visibledatarow, r, scrollHeight);
        for (const { c, startX, endX } of columns) {
            const merge = mergeAt(r, c);
            if (merge) merges.add(merge);
            else renderCell(pass, r, c, startY, startX, endY, endX, lookAt(r, c));
        }
    }

    for (const merge of merges) {
        // A merge's first cell may lie outside the view.
        const [r, c, bottom, right] = merge;
        const look = sheet.look(r, c);
        fillRange(pass, merge, checkCF(r, c, pass.cfCompute)?.bg ?? (look.bg || '#ffffff'));
        const startX = colStartX(sheetCtx.visibledatacolumn, c, scrollWidth);
        const startY = rowStartY(sheetCtx.visibledatarow, r, scrollHeight);
        const endY = rowEndY(sheetCtx.visibledatarow, bottom, scrollHeight);
        const endX = colEndX(sheetCtx.visibledatacolumn, right, scrollWidth);
        renderCell(pass, r, c, startY, startX, endY, endX, look);
    }
}

function renderCell(
    pass: RenderPass,
    r: number,
    c: number,
    startY: number,
    startX: number,
    endY: number,
    endX: number,
    look: Readonly<CellAttrs>,
) {
    const cell = textPartsAt(pass.sheet, r, c, look);
    if (cell.display === '') nullCellRender(pass, r, c, startY, startX, endY, endX, look);
    else cellRender(pass, r, c, startY, startX, endY, endX, cell);
}
