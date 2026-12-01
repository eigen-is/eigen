// The fill handle: dragging the selection's corner shows the range a fill would cover, and the drop fills it from
// the selection. The canvas overlay's mouse handlers call in.

import type { Rect } from '@workspace/lib/sheets/ops';
import type { Context } from '../context';
import type { Apply } from '../session';
import type { PixelRect } from '../types';
import { fill } from '../writers/blocks';
import { colLocation, rowLocation, sheetPoint } from './location';
import { normalizeSelection } from './selection';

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

// The drop of a fill: the selection repeats toward the dropped cell, along the axis the drop is further out on, as
// the preview showed it, and the selection grows over what it covers with its active cell kept, as in Excel.
export function onDropCellSelectEnd(
    ctx: Context,
    apply: Apply,
    e: MouseEvent,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
) {
    ctx.cellSelectExtending = false;
    hideDropCellSelection(container);
    const { x, y } = sheetPoint(ctx, e, cellArea);
    const row = rowLocation(y, ctx.visibledatarow)[2];
    const column = colLocation(x, ctx.visibledatacolumn)[2];
    const last = ctx.selections?.at(-1);
    if (!last) return;
    const [top, bottom] = last.row;
    const [left, right] = last.column;
    const rowsOut = Math.max(top - row, row - bottom, 0);
    const columnsOut = Math.max(left - column, column - right, 0);
    if (rowsOut === 0 && columnsOut === 0) return;
    const target: Rect =
        rowsOut >= columnsOut
            ? [Math.min(top, row), left, Math.max(bottom, row), right]
            : [top, Math.min(left, column), bottom, Math.max(right, column)];
    fill(ctx, apply, [top, left, bottom, right], target);
    ctx.selections = normalizeSelection(ctx, [
        {
            row: [target[0], target[2]],
            column: [target[1], target[3]],
            row_focus: last.row_focus,
            column_focus: last.column_focus,
        },
    ]);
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
