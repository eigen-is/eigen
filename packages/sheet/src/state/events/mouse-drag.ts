// The pointer's move and release over the grid. handleOverlayMouseMove extends the selection, moves the column or row
// resize line, the freeze line, a cell or formula-range drag and the fill handle, and updates the hover on painted
// glyphs. handleOverlayMouseUp ends each drag, writing a resize or a freeze. The sheet overlay calls both from its
// document-level mouse listeners.

import { SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import { cloneDeep, isEqual } from 'es-toolkit/compat';
import type { Context } from '../context';
import { mergeMoveMain } from '../modules/cell';
import { cellGlyphAt } from '../modules/cell-glyph';
import { onDropCellSelect, onDropCellSelectEnd } from '../modules/drop-cell';
import { getFilterButtonAtPosition } from '../modules/filter';
import { handleFormulaInput } from '../modules/formula-editor';
import { onFormulaRangeDragEnd, rangeDrag, rangeDragColumn, rangeDragRow } from '../modules/formula-range';
import { freezeOf, getFrozenHandleLeft, getFrozenHandleTop, scrollToFrozenRowCol } from '../modules/freeze';
import { colLocation, rowLocation, sheetPoint } from '../modules/location';
import { onCellsMove, onCellsMoveEnd } from '../modules/move-cells';
import { extendSelectionGeometry } from '../modules/selection-geometry';
import { cancelPaintModel } from '../modules/toolbar';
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

    if (!ctx.selectionActive && !ctx.scrolling) {
        updateCanvasHover(ctx, e, cellArea);
    }

    if (
        ctx.scrolling ||
        ctx.selectionActive ||
        ctx.rowsSelected ||
        ctx.colsSelected ||
        ctx.cellSelectMoving ||
        ctx.cellSelectExtending ||
        ctx.colsResizing ||
        ctx.rowsResizing
    ) {
        mouseRender(ctx, e, cellInput, cellArea, container, fxInput);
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
    onFormulaRangeDragEnd(ctx);
    onCellsMoveEnd(ctx, apply, globalCache, e, cellArea, container);
    if (ctx.picker.started || ctx.picker.dragColumn || ctx.picker.dragRow) {
        if (document.activeElement?.id === 'sheet-functionbox-cell') {
            if (fxInput) handleFormulaInput(ctx, cellInput, fxInput, 0, undefined, false);
        } else if (cellInput) {
            handleFormulaInput(ctx, fxInput, cellInput, 0, undefined, false);
        }
    }

    if (ctx.selectionActive && ctx.painterSource && !ctx.pickingRange) {
        paintFormat(ctx, apply);
        cancelPaintModel(ctx);
    }

    ctx.selectionActive = false;
    ctx.scrolling = false;
    ctx.rowsSelected = false;
    ctx.colsSelected = false;

    if (ctx.rowsResizing) {
        ctx.rowsResizing = false;

        let delta = e.clientY - ctx.rowsResizeStart[0];

        if (viewY > height) delta -= viewY - height;

        // A press without movement is a click on the boundary, not a resize. The handler goes on rather than returning,
        // because the end of a freeze drag below shares it.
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
        dropFreeze(ctx, apply, false, Math.min(viewX, width - LINE_RIGHT_MARGIN), container);
    }

    if (ctx.rowsFreezeDragging) {
        ctx.rowsFreezeDragging = false;
        dropFreeze(ctx, apply, true, Math.min(viewY, height), container);
    }

    if (ctx.cellSelectExtending) {
        onDropCellSelectEnd(ctx, apply, e, cellArea, container);
    }
}

// A freeze line dropped at `at` px into the view freezes the lines before the nearer edge of the line it is on, and at
// the header edge none, keeping the other axis. The drag moved the handle by hand, so it goes where the pane now ends.
function dropFreeze(ctx: Context, apply: Apply, rows: boolean, at: number, container: HTMLDivElement) {
    const [start, end, line] = rows ? rowLocation(at, ctx.visibledatarow) : colLocation(at, ctx.visibledatacolumn);
    const count = at > (start + end) / 2 ? line + 1 : line;
    freeze(ctx, apply, rows ? { rows: count } : { columns: count });
    const handle = container.querySelector(rows ? '.sheet-rows-freeze-handle' : '.sheet-cols-freeze-handle');
    if (!(handle instanceof HTMLElement)) return;
    if (rows) handle.style.top = `${getFrozenHandleTop(freezeOf(ctx))}px`;
    else handle.style.left = `${getFrozenHandleLeft(freezeOf(ctx))}px`;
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

function mouseRender(
    ctx: Context,
    e: MouseEvent,
    cellInput: HTMLDivElement,
    cellArea: HTMLDivElement,
    container: HTMLDivElement,
    fxInput?: HTMLDivElement | null,
) {
    // A drag past an edge of the grid, headers included, scrolls it by half the distance past the edge, unless it drags
    // a resize or freeze line.
    const draggingLine = ctx.colsResizing || ctx.rowsResizing || ctx.colsFreezeDragging || ctx.rowsFreezeDragging;
    if (ctx.scrolling && !draggingLine) {
        const { viewX, viewY, width, height } = sheetPoint(ctx, e, cellArea);
        const x = viewX + SHEET_ROW_HEADER_WIDTH;
        const y = viewY + SHEET_COLUMN_HEADER_HEIGHT;
        const winW = width - SCROLLBAR_MARGIN;
        if (y < 0 || y > height) cellArea.scrollTop = ctx.scrollTop + (y < 0 ? y : y - height) / 2;
        if (x < 0 || x > winW) cellArea.scrollLeft = ctx.scrollLeft + (x < 0 ? x : x - winW) / 2;
    }

    if (ctx.selectionActive) {
        renderCellSelection(ctx, e, cellArea);
    } else if (ctx.picker.started) {
        rangeDrag(ctx, e, cellInput, cellArea, container, fxInput);
    } else if (ctx.picker.dragRow) {
        rangeDragRow(ctx, e, cellInput, cellArea, container, fxInput);
    } else if (ctx.picker.dragColumn) {
        rangeDragColumn(ctx, e, cellInput, cellArea, container, fxInput);
    } else if (ctx.rowsSelected || ctx.colsSelected || ctx.cellSelectMoving) {
        // Their own handlers draw a header drag and a cell move, so the drags below must not run during one.
    } else if (ctx.cellSelectExtending) {
        onDropCellSelect(ctx, e, cellArea, container);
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
    const [rowStart, rowEnd, row] = rowLocation(y, ctx.visibledatarow);
    const [colStart, colEnd, col] = colLocation(x, ctx.visibledatacolumn);

    const { selections } = ctx;
    const anchor = selections?.[selections.length - 1];
    const last = cloneDeep(anchor);

    if (
        !selections ||
        !anchor ||
        !last ||
        last.left == null ||
        last.top == null ||
        last.height == null ||
        last.width == null ||
        last.row_focus == null ||
        last.column_focus == null
    ) {
        return;
    }

    const rowGeom = extendSelectionGeometry(last.top, last.height, last.row, last.row_focus, rowStart, rowEnd, row);
    let top = rowGeom.start;
    let height = rowGeom.span;
    let rowSelected = rowGeom.selected;

    const colGeom = extendSelectionGeometry(
        last.left,
        last.width,
        last.column,
        last.column_focus,
        colStart,
        colEnd,
        col,
    );
    let left = colGeom.start;
    let width = colGeom.span;
    let columnSelected = colGeom.selected;

    const merged = mergeMoveMain(ctx, columnSelected, rowSelected, top, height, left, width);
    if (merged != null) {
        [columnSelected, rowSelected, top, height, left, width] = merged;
    }

    last.row = rowSelected;
    last.column = columnSelected;

    last.left_move = left;
    last.width_move = width;
    last.top_move = top;
    last.height_move = height;

    // A whole-row selection keeps every column as it extends, and a whole-column selection every row, those the grid
    // grew by since the press included.
    const colMax = ctx.visibledatacolumn.length - 1;
    if (anchor.row_select) {
        last.column[1] = colMax;
        last.width_move = ctx.visibledatacolumn[colMax] - 1;
    }

    const rowMax = ctx.visibledatarow.length - 1;
    if (anchor.column_select) {
        last.row[1] = rowMax;
        last.height_move = ctx.visibledatarow[rowMax] - 1;
    }

    // A move inside the cell the pointer was on changes nothing, and is then no new version.
    if (!isEqual(last, anchor)) ctx.selections = [...selections.slice(0, -1), last];

    scrollToFrozenRowCol(ctx);
}

function renderColResize(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    const { viewX, width } = sheetPoint(ctx, e, cellArea);
    if (viewX < width - LINE_RIGHT_MARGIN) {
        const x = viewX + cellArea.scrollLeft;
        const changeSizeLine = container.querySelector('.sheet-change-size-line');
        if (changeSizeLine instanceof HTMLElement) {
            changeSizeLine.style.left = `${x}px`;
        }
        // The header handle sits in the pane of the resized column. In the main pane it follows the scroll, and in the
        // frozen band it stays put.
        const frozen = freezeOf(ctx)?.columns;
        const inFreeze = frozen != null && ctx.colsResizeStart[1] < frozen.boundary;
        const handleX = inFreeze ? viewX : x;
        const changeSizeCol = container.querySelector('.sheet-cols-change-size');
        if (changeSizeCol instanceof HTMLElement) {
            changeSizeCol.style.left = `${handleX - 2}px`;
        }
    }
}

function renderRowResize(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    const { viewY, height } = sheetPoint(ctx, e, cellArea);
    if (viewY < height) {
        const y = viewY + cellArea.scrollTop;
        const changeSizeLine = container.querySelector('.sheet-change-size-line');
        if (changeSizeLine instanceof HTMLElement) {
            changeSizeLine.style.top = `${y}px`;
        }
        // The handle sits in the pane of the resized row, as renderColResize places it on the other axis.
        const frozen = freezeOf(ctx)?.rows;
        const inFreeze = frozen != null && ctx.rowsResizeStart[1] < frozen.boundary;
        const handleY = inFreeze ? viewY : y;
        const changeSizeRow = container.querySelector('.sheet-rows-change-size');
        if (changeSizeRow instanceof HTMLElement) {
            changeSizeRow.style.top = `${handleY - 2}px`;
        }
    }
}

// A frozen pane starts at the first line, so a freeze drag scrolls back there and shows the lines it will freeze. The
// pointer's place in the view is then its place on the sheet.
function renderColFreezeDrag(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    cellArea.scrollLeft = 0;
    const { viewX, width } = sheetPoint(ctx, e, cellArea);
    const [colStart, colEnd] = colLocation(viewX, ctx.visibledatacolumn);
    const col = viewX > (colStart + colEnd) / 2 ? colEnd : colStart;

    if (viewX < width - LINE_RIGHT_MARGIN) {
        const freezeLine = container.querySelector('.sheet-freeze-drag-line');
        if (freezeLine instanceof HTMLElement) {
            freezeLine.style.left = `${Math.max(0, col - 2)}px`;
        }
        const freezeHandle = container.querySelector('.sheet-cols-freeze-handle');
        if (freezeHandle instanceof HTMLElement) {
            freezeHandle.style.left = `${viewX}px`;
        }
        const changeSizeLine = container.querySelector('.sheet-change-size-line');
        if (changeSizeLine instanceof HTMLElement) {
            changeSizeLine.style.left = `${viewX}px`;
        }
    }
}

function renderRowFreezeDrag(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement, container: HTMLDivElement) {
    cellArea.scrollTop = 0;
    const { viewY, height } = sheetPoint(ctx, e, cellArea);
    const [rowStart, rowEnd] = rowLocation(viewY, ctx.visibledatarow);
    const row = viewY > (rowStart + rowEnd) / 2 ? rowEnd : rowStart;

    if (viewY < height) {
        const freezeLine = container.querySelector('.sheet-freeze-drag-line');
        if (freezeLine instanceof HTMLElement) {
            freezeLine.style.top = `${Math.max(0, row - 2)}px`;
        }
        const freezeHandle = container.querySelector('.sheet-rows-freeze-handle');
        if (freezeHandle instanceof HTMLElement) {
            freezeHandle.style.top = `${viewY}px`;
        }
        const changeSizeLine = container.querySelector('.sheet-change-size-line');
        if (changeSizeLine instanceof HTMLElement) {
            changeSizeLine.style.top = `${viewY}px`;
        }
    }
}
