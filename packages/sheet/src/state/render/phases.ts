// The drawMain cell phases: collect the visible cells, render them, then render each merge's first cell again over
// the merge's whole span.

import type { Rect } from '@workspace/lib/sheets/ops';
import { textPartsAt } from './cell-text';
import { cellRender, nullCellRender } from './cells';
import { colEndX, colStartX, rowEndY, rowStartY } from './geometry';
import type { CellRenderItem, RenderPass } from './types';

// One render item per drawable cell in view. A merge's first-seen cell grows by each of the merge's rows and columns
// in view.
export function collectVisibleCells(pass: RenderPass): CellRenderItem[] {
    const { sheetCtx, sheet, mergeAt, rowStart, rowEnd, colStart, colEnd, scrollWidth, scrollHeight } = pass;
    const cells: CellRenderItem[] = [];
    // A merge's first-seen cell, by the merge's first row and column, as an index into the cells.
    const mergeCache = new Map<string, number>();
    // The columns that show and where each lies, the same for every row.
    const columns: { c: number; startX: number; endX: number }[] = [];
    for (let c = colStart; c <= colEnd; c += 1) {
        if (sheet.column(c).hidden) continue;
        const startX = colStartX(sheetCtx.visibledatacolumn, c, scrollWidth);
        columns.push({ c, startX, endX: colEndX(sheetCtx.visibledatacolumn, c, scrollWidth) });
    }

    for (let r = rowStart; r <= rowEnd; r += 1) {
        const startY = rowStartY(sheetCtx.visibledatarow, r, scrollHeight);
        const endY = rowEndY(sheetCtx.visibledatarow, r, scrollHeight);

        if (sheet.row(r).hidden) {
            continue;
        }

        for (const { c, startX, endX } of columns) {
            const merge = mergeAt(r, c);
            if (merge) {
                const key = `r${merge[0]}c${merge[1]}`;
                if (merge[0] === r && merge[1] === c) {
                    mergeCache.set(key, cells.length);
                } else {
                    const seen = mergeCache.get(key);
                    if (seen === undefined) {
                        mergeCache.set(key, cells.length);
                        cells.push({ r, c, startX, startY, endY, endX, merge });
                    } else {
                        const mergeMain = cells[seen];
                        if (mergeMain.c === c) {
                            mergeMain.endY += endY - startY - 1;
                        }

                        if (mergeMain.r === r) {
                            mergeMain.endX += endX - startX;
                        }
                    }

                    continue;
                }
            }

            cells.push({ r, c, startY, startX, endY, endX, merge });
        }
    }

    return cells;
}

// Renders every collected cell and returns the merges among them, which renderMergedCells draws again whole.
export function renderCells(pass: RenderPass, cells: CellRenderItem[]): Rect[] {
    const { sheet, lookAt } = pass;
    const merges: Rect[] = [];

    for (const item of cells) {
        const { r, c, startY, startX, endY, endX } = item;

        if (item.merge) {
            merges.push(item.merge);
            nullCellRender(pass, r, c, startY, startX, endY, endX, lookAt(r, c));
            continue;
        }
        const cell = textPartsAt(sheet, r, c, lookAt(r, c));
        if (cell.display === '') {
            nullCellRender(pass, r, c, startY, startX, endY, endX, cell.look);
        } else {
            cellRender(pass, r, c, startY, startX, endY, endX, cell);
        }
    }

    return merges;
}

// Re-render each merge over its anchor cell's full span.
export function renderMergedCells(pass: RenderPass, merges: readonly Rect[]) {
    const { sheetCtx, sheet, scrollWidth, scrollHeight } = pass;

    for (const [r, c, bottom, right] of merges) {
        // A merge's first cell may lie outside the view.
        const cell = textPartsAt(sheet, r, c, sheet.look(r, c));

        const startX = colStartX(sheetCtx.visibledatacolumn, c, scrollWidth);
        const startY = rowStartY(sheetCtx.visibledatarow, r, scrollHeight);
        const endY = rowEndY(sheetCtx.visibledatarow, bottom, scrollHeight);
        const endX = colEndX(sheetCtx.visibledatacolumn, right, scrollWidth);

        if (cell.display === '') {
            nullCellRender(pass, r, c, startY, startX, endY, endX, cell.look, true);
        } else {
            cellRender(pass, r, c, startY, startX, endY, endX, cell, true);
        }
    }
}
