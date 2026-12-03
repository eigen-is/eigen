// The grid's resize and freeze handles: a mousedown on a row or column header's edge starts a resize, one on
// the freeze bars starts freezing rows or columns, and the overlay's mousemove and mouseup handlers finish the
// drag. An open edit stays open through either.

import type { Context } from '../context';
import { deselectFloatingObject, takesFormulaReference } from '../modules';
import { colLocation, rowLocation, sheetPoint } from '../modules/location';

type Axis = 'rows' | 'columns';

// Lays a drag line across the grid, `along` px down for rows or in for columns, with its border on the far side. It
// is as long as the cell area the other way, scrolled in.
function placeLine(ctx: Context, line: Element | null, axis: Axis, along: number, border: number, cellArea: Element) {
    if (!(line instanceof HTMLElement)) return;
    const { width, height } = cellArea.getBoundingClientRect();
    const rows = axis === 'rows';
    line.style.top = rows ? `${along}px` : '0';
    line.style.left = rows ? '0' : `${along}px`;
    line.style.width = rows ? `${width + ctx.scrollLeft}px` : '1px';
    line.style.height = rows ? '1px' : `${height + ctx.scrollTop}px`;
    line.style.borderWidth = rows ? `0 0 ${border}px 0` : `0 ${border}px 0 0`;
}

export function handleSizeHandleMouseDown(
    ctx: Context,
    e: MouseEvent,
    axis: Axis,
    workbookContainer: HTMLDivElement,
    cellArea: HTMLDivElement,
) {
    deselectFloatingObject(ctx);
    // While a formula waits for a reference, a press on a header edge resizes nothing.
    if (takesFormulaReference(ctx)) return;
    const point = sheetPoint(ctx, e, cellArea);
    const [, edge, index] =
        axis === 'rows' ? rowLocation(point.y, ctx.visibledatarow) : colLocation(point.x, ctx.visibledatacolumn);
    if (axis === 'rows') {
        ctx.rowsResizing = true;
        ctx.rowsResizeStart = [e.clientY, index];
    } else {
        ctx.colsResizing = true;
        ctx.colsResizeStart = [e.clientX, index];
    }
    ctx.scrolling = true;
    placeLine(ctx, workbookContainer.querySelector('.sheet-change-size-line'), axis, edge, 1, cellArea);
    e.stopPropagation();
}

export function handleFreezeHandleMouseDown(
    ctx: Context,
    e: MouseEvent,
    axis: Axis,
    workbookContainer: HTMLDivElement,
    cellArea: HTMLDivElement,
) {
    deselectFloatingObject(ctx);
    const point = sheetPoint(ctx, e, cellArea);
    // The drag lines live on the main pane's transform, so they take its position even over a frozen pane.
    const edge =
        axis === 'rows'
            ? rowLocation(point.viewY + ctx.scrollTop, ctx.visibledatarow)[1]
            : colLocation(point.viewX + ctx.scrollLeft, ctx.visibledatacolumn)[1];
    if (axis === 'rows') ctx.rowsFreezeDragging = true;
    else ctx.colsFreezeDragging = true;
    ctx.scrolling = true;
    placeLine(ctx, workbookContainer.querySelector('.sheet-freeze-drag-line'), axis, edge - 3, 3, cellArea);
    placeLine(ctx, workbookContainer.querySelector('.sheet-change-size-line'), axis, edge - 3, 1, cellArea);
    e.stopPropagation();
}
