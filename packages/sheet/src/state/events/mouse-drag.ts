// The pointer's move and release over the grid. handleOverlayMouseMove extends the selection, moves the column or row
// resize line, the freeze line, a cell or formula-range drag and the fill handle, and updates the hover on painted
// glyphs. handleOverlayMouseUp ends each drag, writing a resize or a freeze. The sheet overlay calls both from its
// document-level mouse listeners.

import { SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import { isEqual } from 'es-toolkit';
import type { Context } from '../context';
import { cellGlyphAt } from '../modules/cell-glyph';
import { onFill, onFillEnd } from '../modules/fill-handle';
import { getFilterButtonAtPosition } from '../modules/filter';
import { handleFormulaInput } from '../modules/formula-editor';
import { dragPick } from '../modules/formula-range';
import { freezeOf, getFrozenHandleLeft, getFrozenHandleTop, scrollToFrozenRowCol } from '../modules/freeze';
import { lineAt, sheetPoint } from '../modules/location';
import { onCellsMove, onCellsMoveEnd } from '../modules/move-cells';
import { extendSelection, extendWholeLines } from '../modules/selection';
import { cancelFormatPainter } from '../modules/toolbar';
import type { Apply } from '../session';
import type { GlobalCache } from '../types';
import { dragLine, freeze } from '../writers/layout';
import { paintFormat } from '../writers/looks';

// A resize or freeze line stops this far before the cell area's right edge.
const LINE_RIGHT_MARGIN = 54;
// A drag this close to the cell area's right edge scrolls, as it nears the vertical scrollbar.
const SCROLLBAR_MARGIN = 14;

export function handleOverlayMouseMove(
    ctx: Context,
    globalCache: GlobalCache,
    e: MouseEvent,
    cellInput: HTMLDivElement,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
    fxInput?: HTMLDivElement | null,
) {
    onCellsMove(ctx, globalCache, e, cellArea, container);

    if (!ctx.selectionActive && !ctx.dragging) {
        updateCanvasHover(ctx, e, cellArea);
    }

    if (
        ctx.dragging ||
        ctx.selectionActive ||
        ctx.cellSelectMoving ||
        ctx.cellSelectExtending ||
        ctx.colsResizing ||
        ctx.rowsResizing
    ) {
        followDrag(ctx, globalCache, e, cellInput, cellArea, container, fxInput);
    }
}

export function handleOverlayMouseUp(
    ctx: Context,
    apply: Apply,
    globalCache: GlobalCache,
    e: MouseEvent,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
    cellInput: HTMLDivElement | null,
    fxInput: HTMLDivElement | null,
) {
    const { viewX, viewY, width, height } = sheetPoint(ctx, e, cellArea);
    // Lines that move under a drag of cells or a fill, or another sheet on screen, end it before the release, so both ends run on every release, to
    // take the preview away.
    onCellsMoveEnd(ctx, apply, globalCache, e, cellArea, container);
    if (ctx.picker.picking) {
        if (document.activeElement?.id === 'sheet-functionbox-cell') {
            if (fxInput) handleFormulaInput(ctx, cellInput, fxInput, { refreshRangeSelect: false });
        } else if (cellInput) {
            handleFormulaInput(ctx, fxInput, cellInput, { refreshRangeSelect: false });
        }
    }

    // A right press on a header selects its line for the menu, and paints nothing.
    if (ctx.selectionActive && ctx.painterSource && !ctx.pickingRange && e.button !== 2) {
        paintFormat(ctx, apply);
        cancelFormatPainter(ctx);
    }

    ctx.selectionActive = false;
    ctx.dragging = false;

    if (ctx.rowsResizing) {
        ctx.rowsResizing = false;

        let delta = e.clientY - ctx.rowsResizeStart[0];

        if (viewY > height) delta -= viewY - height;

        // A press without movement is a click on the boundary, not a resize.
        if (delta !== 0) dragLine(ctx, apply, true, ctx.rowsResizeStart[1], delta);
    }

    if (ctx.colsResizing) {
        ctx.colsResizing = false;

        let delta = e.clientX - ctx.colsResizeStart[0];

        const maxX = width - LINE_RIGHT_MARGIN;
        if (viewX > maxX) delta -= viewX - maxX;

        if (delta !== 0) dragLine(ctx, apply, false, ctx.colsResizeStart[1], delta);
    }

    if (ctx.colsFreezeDragging) {
        ctx.colsFreezeDragging = false;
        dropFreeze(ctx, apply, false, Math.min(viewX, width - LINE_RIGHT_MARGIN));
    }

    if (ctx.rowsFreezeDragging) {
        ctx.rowsFreezeDragging = false;
        dropFreeze(ctx, apply, true, Math.min(viewY, height));
    }
    // A freeze drag moved its handle by hand, also one another sheet on screen ended, so it goes where the pane ends.
    place(container, '.sheet-rows-freeze-handle', 'top', getFrozenHandleTop(freezeOf(ctx)));
    place(container, '.sheet-cols-freeze-handle', 'left', getFrozenHandleLeft(freezeOf(ctx)));

    onFillEnd(ctx, apply, globalCache, e, cellArea, container);
}

// Writes only on a change, so a mouse move that changes nothing redraws nothing. Over a glyph the drag handles drop
// their cursors, because a press there goes to the cell, not the handle.
function updateCanvasHover(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement) {
    const { x, y, inside } = sheetPoint(ctx, e, cellArea);
    const col = inside && ctx.filterOptions != null ? getFilterButtonAtPosition(ctx, x, y)?.col : undefined;
    const glyph = inside ? cellGlyphAt(ctx, x, y) : undefined;
    if (ctx.filterButtonHover !== col) ctx.filterButtonHover = col;
    if (ctx.cellGlyphHover !== glyph) ctx.cellGlyphHover = glyph;
}

function followDrag(
    ctx: Context,
    globalCache: GlobalCache,
    e: MouseEvent,
    cellInput: HTMLDivElement,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
    fxInput?: HTMLDivElement | null,
) {
    // A drag past an edge of the grid, headers included, scrolls it by half the distance past the edge, unless it drags
    // a resize or freeze line.
    const draggingLine = ctx.colsResizing || ctx.rowsResizing || ctx.colsFreezeDragging || ctx.rowsFreezeDragging;
    if (ctx.dragging && !draggingLine) {
        const { viewX, viewY, width, height } = sheetPoint(ctx, e, cellArea);
        const x = viewX + SHEET_ROW_HEADER_WIDTH;
        const y = viewY + SHEET_COLUMN_HEADER_HEIGHT;
        const right = width - SCROLLBAR_MARGIN;
        if (y < 0 || y > height) cellArea.scrollTop = ctx.scrollTop + (y < 0 ? y : y - height) / 2;
        if (x < 0 || x > right) cellArea.scrollLeft = ctx.scrollLeft + (x < 0 ? x : x - right) / 2;
    }

    if (ctx.selectionActive) {
        renderCellSelection(ctx, e, cellArea);
    } else if (ctx.picker.picking) {
        dragPick(ctx, e, cellInput, cellArea, fxInput);
    } else if (ctx.cellSelectMoving) {
        // onCellsMove draws it, so the drags below must not run during one.
    } else if (ctx.cellSelectExtending) {
        onFill(ctx, globalCache, e, cellArea, container);
    } else if (ctx.colsResizing) {
        renderColResize(ctx, e, cellArea, container);
    } else if (ctx.rowsResizing) {
        renderRowResize(ctx, e, cellArea, container);
    } else if (ctx.colsFreezeDragging) {
        renderColFreezeDrag(ctx, e, cellArea, container);
    } else if (ctx.rowsFreezeDragging) {
        renderRowFreezeDrag(ctx, e, cellArea, container);
    }
}

function renderCellSelection(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement) {
    const { x, y } = sheetPoint(ctx, e, cellArea);
    const row = lineAt(y, ctx.visibledatarow)[2];
    const column = lineAt(x, ctx.visibledatacolumn)[2];

    const before = ctx.selections;
    const last = before?.at(-1);
    if (last?.row_select) extendWholeLines(ctx, 'row', row);
    else if (last?.column_select) extendWholeLines(ctx, 'column', column);
    else extendSelection(ctx, { row, column });
    // A move inside the cell the pointer was on changes nothing, and is then no new version.
    if (isEqual(ctx.selections, before)) ctx.selections = before;

    scrollToFrozenRowCol(ctx);
}

function renderColResize(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    const { viewX, width } = sheetPoint(ctx, e, cellArea);
    if (viewX >= width - LINE_RIGHT_MARGIN) return;
    const x = viewX + cellArea.scrollLeft;
    place(container, '.sheet-change-size-line', 'left', x);
    // The header handle sits in the pane of the resized column. In the main pane it follows the scroll, and in the
    // frozen band it stays put.
    const frozen = freezeOf(ctx)?.columns;
    const inFreeze = frozen != null && ctx.colsResizeStart[1] < frozen.boundary;
    place(container, '.sheet-cols-change-size', 'left', (inFreeze ? viewX : x) - 2);
}

function renderRowResize(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    const { viewY, height } = sheetPoint(ctx, e, cellArea);
    if (viewY >= height) return;
    const y = viewY + cellArea.scrollTop;
    place(container, '.sheet-change-size-line', 'top', y);
    const frozen = freezeOf(ctx)?.rows;
    const inFreeze = frozen != null && ctx.rowsResizeStart[1] < frozen.boundary;
    place(container, '.sheet-rows-change-size', 'top', (inFreeze ? viewY : y) - 2);
}

// A frozen pane starts at the first line, so a freeze drag scrolls back there and shows the lines it will freeze. The
// pointer's place in the view is then its place on the sheet.
function renderColFreezeDrag(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    cellArea.scrollLeft = 0;
    const { viewX, width } = sheetPoint(ctx, e, cellArea);
    if (viewX >= width - LINE_RIGHT_MARGIN) return;
    const [start, end] = lineAt(viewX, ctx.visibledatacolumn);
    const edge = viewX > (start + end) / 2 ? end : start;
    place(container, '.sheet-freeze-drag-line', 'left', Math.max(0, edge - 2));
    place(container, '.sheet-cols-freeze-handle', 'left', viewX);
    place(container, '.sheet-change-size-line', 'left', viewX);
}

function renderRowFreezeDrag(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    cellArea.scrollTop = 0;
    const { viewY, height } = sheetPoint(ctx, e, cellArea);
    if (viewY >= height) return;
    const [start, end] = lineAt(viewY, ctx.visibledatarow);
    const edge = viewY > (start + end) / 2 ? end : start;
    place(container, '.sheet-freeze-drag-line', 'top', Math.max(0, edge - 2));
    place(container, '.sheet-rows-freeze-handle', 'top', viewY);
    place(container, '.sheet-change-size-line', 'top', viewY);
}

// A freeze line dropped at `at` px into the view freezes the lines before the nearer edge of the line it is on, and at
// the header edge none, keeping the other axis.
function dropFreeze(ctx: Context, apply: Apply, rows: boolean, at: number) {
    const [start, end, line] = lineAt(at, rows ? ctx.visibledatarow : ctx.visibledatacolumn);
    const count = at > (start + end) / 2 ? line + 1 : line;
    freeze(ctx, apply, rows ? { rows: count } : { columns: count });
}

// Moves a drag line or a handle by hand, outside React, as it follows every mouse move.
function place(container: HTMLDivElement, selector: string, side: 'left' | 'top', at: number) {
    const element = container.querySelector(selector);
    if (element instanceof HTMLElement) element.style[side] = `${at}px`;
}
