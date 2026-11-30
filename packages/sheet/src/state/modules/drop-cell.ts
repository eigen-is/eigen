// The fill handle: dragging the selection's corner shows the range a fill would cover. The canvas overlay's mouse
// handlers call in.

import type { Context } from '../context';
import { notYet } from '../not-yet';
import type { PixelRect } from '../types';
import { colLocation, rowLocation, sheetPoint } from './location';

export function createDropCellRange(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    ctx.cellSelectExtending = true;
    ctx.scrolling = true;

    const { x, y } = sheetPoint(ctx, e, cellArea);
    const [rowTop, rowBottom, rowIndex] = rowLocation(y, ctx.visibledatarow);
    const [colLeft, colRight, colIndex] = colLocation(x, ctx.visibledatacolumn);

    ctx.cellSelectExtendIndex = [rowIndex, colIndex];

    showDropCellSelection(
        { left: colLeft, width: colRight - colLeft - 1, top: rowTop, height: rowBottom - rowTop - 1 },
        container,
    );
}

export function onDropCellSelect(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    const { x, y } = sheetPoint(ctx, e, cellArea);
    const [rowTop, rowBottom, rowIndex] = rowLocation(y, ctx.visibledatarow);
    const [colLeft, colRight, colIndex] = colLocation(x, ctx.visibledatacolumn);
    const [pressedRow, pressedCol] = ctx.cellSelectExtendIndex;

    if (!ctx.selections) return;
    const [firstRow, lastRow] = ctx.selections[0].row;
    const [firstCol, lastCol] = ctx.selections[0].column;

    let top = ctx.selections[0].top_move;
    let height = ctx.selections[0].height_move;
    let left = ctx.selections[0].left_move;
    let width = ctx.selections[0].width_move;

    if (top == null || height == null || left == null || width == null) return;
    if (Math.abs(pressedRow - rowIndex) > Math.abs(pressedCol - colIndex)) {
        if (rowIndex < firstRow || rowIndex > lastRow) {
            if (top >= rowTop) {
                height += top - rowTop;
                top = rowTop;
            } else {
                height = rowBottom - top - 1;
            }
        }
    } else if (colIndex < firstCol || colIndex > lastCol) {
        if (left >= colLeft) {
            width += left - colLeft;
            left = colLeft;
        } else {
            width = colRight - left - 1;
        }
    }

    showDropCellSelection({ left, width, top, height }, container);
}

// The drop of a fill: no writer of a fill is built yet, so a drop off the range says so.
export function onDropCellSelectEnd(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    ctx.cellSelectExtending = false;
    hideDropCellSelection(container);
    const { x, y } = sheetPoint(ctx, e, cellArea);
    const row = rowLocation(y, ctx.visibledatarow)[2];
    const column = colLocation(x, ctx.visibledatacolumn)[2];
    const last = ctx.selections?.at(-1);
    if (last && !(row >= last.row[0] && row <= last.row[1] && column >= last.column[0] && column <= last.column[1])) {
        notYet(ctx, 'Filling');
    }
}

// The extend preview renders once per overlay pane region; write every copy, as each region's clip shows its portion.
function showDropCellSelection({ width, height, top, left }: PixelRect, container: HTMLDivElement) {
    for (const selectedExtend of container.querySelectorAll('.sheet-cell-selected-extend')) {
        if (!(selectedExtend instanceof HTMLElement)) continue;
        selectedExtend.style.left = `${left}px`;
        selectedExtend.style.width = `${width}px`;
        selectedExtend.style.top = `${top}px`;
        selectedExtend.style.height = `${height}px`;
        selectedExtend.style.display = 'block';
    }
}

function hideDropCellSelection(container: HTMLDivElement) {
    for (const selectedExtend of container.querySelectorAll('.sheet-cell-selected-extend')) {
        if (!(selectedExtend instanceof HTMLElement)) continue;
        selectedExtend.style.display = 'none';
    }
}
