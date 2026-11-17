// The drawMain cell phases: collect the visible cells, render them, then
// re-render merge anchors over their full span.

import { textPartsAt } from './cell-text';
import { cellRender, nullCellRender } from './cells';
import { colEndX, colStartX, rowEndY, rowStartY } from './geometry';
import type { CellRenderItem, RenderPass } from './types';

// Walk the visible grid, recording a render item per drawable cell. Visible
// members of a merge accumulate the merge's on-screen extent onto its
// first-seen item (endY grows per spanned row, endX per spanned column —
// subtle inherited logic, kept verbatim).
export function collectVisibleCells(pass: RenderPass): CellRenderItem[] {
    const { sheetCtx, sheet, mergeAt, rowStart, rowEnd, colStart, colEnd, scrollWidth, scrollHeight } = pass;
    const cells: CellRenderItem[] = [];
    const mergeCache: Record<string, number> = {};
    const hiddenColumns = new Set<number>();
    for (let c = colStart; c <= colEnd; c += 1) if (sheet.column(c).hidden) hiddenColumns.add(c);

    for (let r = rowStart; r <= rowEnd; r += 1) {
        const startY = rowStartY(sheetCtx.visibledatarow, r, scrollHeight);
        const endY = rowEndY(sheetCtx.visibledatarow, r, scrollHeight);

        if (sheet.row(r).hidden) {
            continue;
        }

        for (let c = colStart; c <= colEnd; c += 1) {
            const startX = colStartX(sheetCtx.visibledatacolumn, c, scrollWidth);
            const endX = colEndX(sheetCtx.visibledatacolumn, c, scrollWidth);

            if (hiddenColumns.has(c)) {
                continue;
            }

            const merge = mergeAt(r, c);
            if (merge) {
                const key = `r${merge[0]}c${merge[1]}`;
                if (merge[0] === r && merge[1] === c) {
                    mergeCache[key] = cells.length;
                } else {
                    const mergeMain = cells[mergeCache[key]];

                    if (mergeMain == null) {
                        mergeCache[key] = cells.length;
                        cells.push({ r, c, startX, startY, endY, endX, merge });
                    } else {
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

// Render every collected cell. Merge members defer to the reprocess pass
// and are returned (their anchor re-renders over the full span).
export function renderCells(pass: RenderPass, cells: CellRenderItem[]): CellRenderItem[] {
    const { sheet } = pass;
    const mergedCells: CellRenderItem[] = [];

    for (const item of cells) {
        const { r, c, startY, startX, endY, endX } = item;

        if (item.merge) {
            mergedCells.push(item);
            nullCellRender(pass, r, c, startY, startX, endY, endX, sheet.look(r, c));
            continue;
        }
        const cell = textPartsAt(sheet, r, c);
        if (cell.display === '') {
            nullCellRender(pass, r, c, startY, startX, endY, endX, cell.look);
        } else {
            cellRender(pass, r, c, startY, startX, endY, endX, cell);
        }
    }

    return mergedCells;
}

// Re-render each merge over its anchor cell's full span.
export function renderMergedCells(pass: RenderPass, mergedCells: CellRenderItem[]) {
    const { sheetCtx, sheet, scrollWidth, scrollHeight } = pass;

    for (const { merge } of mergedCells) {
        if (!merge) continue;
        const [r, c, bottom, right] = merge;
        const cell = textPartsAt(sheet, r, c);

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
