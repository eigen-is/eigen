// Dragging a selection by its border to move the cells: onCellsMoveStart grabs it, onCellsMove draws where it
// would land, and onCellsMoveEnd moves the cells there, as a cut and a paste would, and the selection with them. A
// pointer past the view lands at the view's edge. The overlay's mouse handlers call all three.

import type { Rect } from '@workspace/lib/sheets/ops';
import { clamp } from 'es-toolkit';
import type { Context } from '../context';
import type { Apply } from '../session';
import type { GlobalCache, PixelRect, Selection } from '../types';
import { moveCells } from '../writers/cells';
import { colLocation, colLocationByIndex, rowLocation, rowLocationByIndex, sheetPoint } from './location';
import { normalizeSelection } from './selection';

const DRAG_CELL_THRESHOLD = 8;

export function onCellsMoveStart(
    ctx: Context,
    globalCache: GlobalCache,
    e: MouseEvent,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
) {
    if (!ctx.allowEdit) return;

    globalCache.dragCellStartPos = { x: e.clientX, y: e.clientY };
    ctx.cellSelectMoving = true;
    ctx.dragging = true;

    const range = ctx.selections?.at(-1);
    if (range == null) return;

    // A press on the band can sit just past the range, and the cell it grabs is the range's nearest.
    const { x, y } = sheetPoint(ctx, e, cellArea);
    const rowGrabbed = clamp(rowLocation(y, ctx.visibledatarow)[2], range.row[0], range.row[1]);
    const columnGrabbed = clamp(colLocation(x, ctx.visibledatacolumn)[2], range.column[0], range.column[1]);
    const [rowStart, rowEnd] = rowLocationByIndex(rowGrabbed, ctx.visibledatarow);
    const [columnStart, columnEnd] = colLocationByIndex(columnGrabbed, ctx.visibledatacolumn);

    ctx.cellSelectMoveIndex = [rowGrabbed, columnGrabbed];

    showMovePreview(container, {
        left: columnStart,
        top: rowStart,
        width: columnEnd - columnStart - 1,
        height: rowEnd - rowStart - 1,
    });
}

export function onCellsMove(
    ctx: Context,
    globalCache: GlobalCache,
    e: MouseEvent,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
) {
    if (!ctx.cellSelectMoving) return;
    if (globalCache.dragCellStartPos != null) {
        const deltaX = Math.abs(globalCache.dragCellStartPos.x - e.clientX);
        const deltaY = Math.abs(globalCache.dragCellStartPos.y - e.clientY);
        if (deltaX < DRAG_CELL_THRESHOLD && deltaY < DRAG_CELL_THRESHOLD) {
            return;
        }
        globalCache.dragCellStartPos = undefined;
    }
    const range = ctx.selections?.at(-1);
    if (range == null) return;

    const { row, column } = moveLanding(ctx, e, cellArea, range);
    const columnStart = column[0] === 0 ? 0 : ctx.visibledatacolumn[column[0] - 1];
    const columnEnd = ctx.visibledatacolumn[column[1]];
    const rowStart = row[0] === 0 ? 0 : ctx.visibledatarow[row[0] - 1];
    const rowEnd = ctx.visibledatarow[row[1]];

    showMovePreview(container, {
        left: columnStart,
        top: rowStart,
        width: columnEnd - columnStart - 2,
        height: rowEnd - rowStart - 2,
    });
}

export function onCellsMoveEnd(
    ctx: Context,
    apply: Apply,
    globalCache: GlobalCache,
    e: MouseEvent,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
) {
    // Lines that move under a drag end it before the release, which still takes the preview away.
    showMovePreview(container, null);
    const stayed = globalCache.dragCellStartPos != null;
    globalCache.dragCellStartPos = undefined;
    if (!ctx.cellSelectMoving) return;
    ctx.cellSelectMoving = false;
    if (stayed) return;

    const last = ctx.selections?.at(-1);
    if (last == null) return;
    const { row, column } = moveLanding(ctx, e, cellArea, last);
    if (row[0] === last.row[0] && column[0] === last.column[0]) return;
    const from: Rect = [last.row[0], last.column[0], last.row[1], last.column[1]];
    if (!moveCells(ctx, apply, ctx.currentSheetId, from, row[0], column[0])) return;
    const moved = {
        row,
        column,
        row_focus: row[0] + (last.row_focus ?? last.row[0]) - last.row[0],
        column_focus: column[0] + (last.column_focus ?? last.column[0]) - last.column[0],
    };
    ctx.selections = normalizeSelection(ctx, [...(ctx.selections ?? []).slice(0, -1), moved]);
}

// Where a dragged range lands: the cell under the pointer, the pointer held inside the view and the range on the sheet.
function moveLanding(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, range: Selection) {
    const { left, top, width, height } = cellArea.getBoundingClientRect();
    // A pixel in from each edge, since a row or column owns its far edge and the view's first pixel can be the one
    // scrolled out.
    const { x, y } = sheetPoint(
        ctx,
        {
            clientX: clamp(e.clientX, left + 1, left + width - 1),
            clientY: clamp(e.clientY, top + 1, top + height - 1),
        },
        cellArea,
    );
    const [rowGrabbed, columnGrabbed] = ctx.cellSelectMoveIndex;
    const rowSpan = range.row[1] - range.row[0];
    const columnSpan = range.column[1] - range.column[0];
    const rowLast = ctx.visibledatarow.length - 1 - rowSpan;
    const columnLast = ctx.visibledatacolumn.length - 1 - columnSpan;
    const row = clamp(range.row[0] - rowGrabbed + rowLocation(y, ctx.visibledatarow)[2], 0, rowLast);
    const column = clamp(range.column[0] - columnGrabbed + colLocation(x, ctx.visibledatacolumn)[2], 0, columnLast);
    return { row: [row, row + rowSpan], column: [column, column + columnSpan] };
}

// The preview renders once per pane, and each pane's clip shows its part. Null hides it.
function showMovePreview(container: HTMLDivElement, box: PixelRect | null) {
    for (const ele of container.querySelectorAll('.sheet-cell-selected-move')) {
        if (!(ele instanceof HTMLElement)) continue;
        if (!box) {
            ele.style.display = 'none';
            continue;
        }
        ele.style.left = `${box.left}px`;
        ele.style.top = `${box.top}px`;
        ele.style.width = `${box.width}px`;
        ele.style.height = `${box.height}px`;
        ele.style.display = 'block';
    }
}
