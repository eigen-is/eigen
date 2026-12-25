// The fill handle: dragging the selection's corner shows the range a fill would cover, and the drop fills it from
// the selection, continuing the series its cells start. The canvas overlay's mouse handlers call in.

import type { Rect } from '@workspace/lib/sheets/ops';
import type { Context } from '../context';
import type { Apply } from '../session';
import type { PixelRect, Selection } from '../types';
import { fill } from '../writers/blocks';
import { colLocation, rowLocation, sheetPoint } from './location';
import { normalizeSelection } from './selection';

export function createDropCellRange(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    ctx.cellSelectExtending = true;
    ctx.dragging = true;

    const { x, y } = sheetPoint(ctx, e, cellArea);
    const [rowTop, rowBottom] = rowLocation(y, ctx.visibledatarow);
    const [colLeft, colRight] = colLocation(x, ctx.visibledatacolumn);
    showDropCellSelection(
        { left: colLeft, width: colRight - colLeft - 1, top: rowTop, height: rowBottom - rowTop - 1 },
        container,
    );
}

// How many rows and how many columns a cell lies outside the selection. A fill takes the axis it is further out on,
// rows on a tie, in the preview and at the drop alike.
function linesOut({ row: [top, bottom], column: [left, right] }: Selection, row: number, column: number) {
    return [Math.max(top - row, row - bottom, 0), Math.max(left - column, column - right, 0)];
}

export function onDropCellSelect(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    const { x, y } = sheetPoint(ctx, e, cellArea);
    const [rowTop, rowBottom, row] = rowLocation(y, ctx.visibledatarow);
    const [colLeft, colRight, column] = colLocation(x, ctx.visibledatacolumn);
    const selection = ctx.selections?.at(-1);
    if (!selection) return;
    let { top_move: top, height_move: height, left_move: left, width_move: width } = selection;
    if (top == null || height == null || left == null || width == null) return;
    const [rowsOut, columnsOut] = linesOut(selection, row, column);
    if (rowsOut > 0 && rowsOut >= columnsOut) {
        if (top >= rowTop) {
            height += top - rowTop;
            top = rowTop;
        } else {
            height = rowBottom - top - 1;
        }
    } else if (columnsOut > 0) {
        if (left >= colLeft) {
            width += left - colLeft;
            left = colLeft;
        } else {
            width = colRight - left - 1;
        }
    }

    showDropCellSelection({ left, width, top, height }, container);
}

// The drop of a fill: the selection continues toward the dropped cell, as the preview showed it, and the selection grows
// over what it covers with its active cell kept, as in Excel.
export function onDropCellSelectEnd(
    ctx: Context,
    apply: Apply,
    e: MouseEvent,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
) {
    // Lines that move under a drag end it before the release, which still takes the preview away.
    hideDropCellSelection(container);
    if (!ctx.cellSelectExtending) return;
    ctx.cellSelectExtending = false;
    const { x, y } = sheetPoint(ctx, e, cellArea);
    const row = rowLocation(y, ctx.visibledatarow)[2];
    const column = colLocation(x, ctx.visibledatacolumn)[2];
    const last = ctx.selections?.at(-1);
    if (!last) return;
    const [top, bottom] = last.row;
    const [left, right] = last.column;
    const [rowsOut, columnsOut] = linesOut(last, row, column);
    if (rowsOut === 0 && columnsOut === 0) return;
    const target: Rect =
        rowsOut >= columnsOut
            ? [Math.min(top, row), left, Math.max(bottom, row), right]
            : [top, Math.min(left, column), bottom, Math.max(right, column)];
    fill(ctx, apply, [top, left, bottom, right], target, true);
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
