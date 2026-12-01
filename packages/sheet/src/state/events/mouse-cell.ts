// The grid's clicks on cells. A mousedown selects a cell or a range, extends it with Shift, adds one with ⌘ or Ctrl,
// picks a reference while a formula is being typed, types any other open edit into its cell, or does a painted
// glyph's job, such as ticking a tick box. A double click opens the cell editor, and a right click or a long press
// selects the cell and opens the context menu. A press that only closes an app-bar menu is swallowed while a formula
// is composed. The sheet overlay calls these from its DOM handlers; the drag that follows a press lives in its own
// file.

import { isNil } from 'es-toolkit/compat';
import type { Context } from '../context';
import { caretTakesRange, cellFocus, deselectFloatingObject, getCellDataValidation, holdsTickBox } from '../modules';
import { mergeBorder, mergeMoveMain } from '../modules/cell';
import { openCellEditor } from '../modules/cell-editor';
import type { CellGlyph } from '../modules/cell-glyph';
import { cellGlyphAt } from '../modules/cell-glyph';
import { getFilterButtonAtPosition } from '../modules/filter';
import { pickFormulaRange, takesFormulaReference } from '../modules/formula-range';
import { showLinkCard } from '../modules/hyperlink';
import { colLocation, rowLocation, sheetPoint } from '../modules/location';
import { normalizeSelection, selectAll } from '../modules/selection';
import { cellRange, extendSelectionGeometry, wholeLineRange } from '../modules/selection-geometry';
import { notYet } from '../not-yet';
import type { Apply } from '../session';
import type { GlobalCache, Selection } from '../types';
import { commitEdit } from '../writers/typing';

// A glyph outranks the selection's drag handles, so a handle asks this before its mousedown starts a drag, outside a
// recipe. The press then bubbles to the cell area, whose handleCellAreaMouseDown does the glyph's job.
export function cellGlyphAtPointer(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement): CellGlyph | undefined {
    const { x, y, inside } = sheetPoint(ctx, e, cellArea);
    return inside ? cellGlyphAt(ctx, x, y) : undefined;
}

// Swallows the press on the grid that only closes a menu while a formula waits for a reference, and says whether it
// did. It keeps the focus in the editor, as a reference press does, or the caret would go back to the start.
export function swallowMenuPress(ctx: Context, globalCache: GlobalCache, e: MouseEvent): boolean {
    if (!globalCache.pressClosedMenu || !takesFormulaReference(ctx)) return false;
    e.preventDefault();
    return true;
}

// Returns true when the filter button consumed the click (the caller must then
// skip the cell-input focus, whose auto-scroll would close the just-opened menu).
export function handleCellAreaMouseDown(
    ctx: Context,
    apply: Apply,
    globalCache: GlobalCache,
    e: MouseEvent,
    cellInput: HTMLDivElement,
    cellArea: HTMLDivElement,
    fxInput?: HTMLDivElement | null,
) {
    ctx.filterContextMenu = undefined;
    if (swallowMenuPress(ctx, globalCache, e)) return;

    deselectFloatingObject(ctx);
    const { x, y, inside, pane } = sheetPoint(ctx, e, cellArea);
    if (!inside) return;

    // Canvas-drawn autofilter button: a plain left click opens the filter menu
    // anchored under the button; right/middle clicks fall through to selection.
    if (e.button === 0 && ctx.filterOptions != null) {
        const filterButton = getFilterButtonAtPosition(ctx, x, y);
        if (filterButton != null) {
            const { startRow, endRow, startCol, endCol } = ctx.filterOptions;
            ctx.filterContextMenu = {
                // Viewport-space anchor from the click's offset inside the button —
                // freeze-correct by construction (click and button share a region).
                x: e.clientX - (x - filterButton.left),
                y: e.clientY - (y - filterButton.top) + filterButton.height,
                col: filterButton.col,
                startRow,
                endRow,
                startCol,
                endCol,
            };
            // Keep the browser from focusing the overlay on this mousedown — that
            // focus shift would dismiss the just-opened menu via onFocusOutside.
            e.preventDefault();
            return true;
        }
    }

    // The pressed cell, or the merge it lies in: its start and end pixels and its first and last line on each axis.
    const [rowStart, rowEnd, rowAt] = rowLocation(y, ctx.visibledatarow);
    const [columnStart, columnEnd, columnAt] = colLocation(x, ctx.visibledatacolumn);
    const merge = mergeBorder(ctx, rowAt, columnAt);
    const rows = merge?.row ?? [rowStart, rowEnd, rowAt, rowAt];
    const columns = merge?.column ?? [columnStart, columnEnd, columnAt, columnAt];
    const [top, bottom, row, lastRow] = rows;
    const [left, right, column, lastColumn] = columns;

    showLinkCard(ctx, row, column, false, true);

    // While a cell edit is open the click belongs to the edit, so it fires no glyph. A toggle would write the cell and
    // recalculate behind the formula the user is still typing.
    const glyph = e.button !== 2 && ctx.editingCellPosition.length === 0 ? cellGlyphAt(ctx, x, y) : undefined;

    if (glyph === 'checkbox' && holdsTickBox(ctx, row, column)) notYet(ctx, 'Ticking a box');

    cellFocus(ctx, row, column);

    // cellFocus has just put the list's hidden anchor on this cell, and skips that when editing is not allowed, so a
    // read-only viewer sees the chevron but gets no list.
    if (glyph === 'dropdown' && ctx.allowEdit) ctx.validationListOpen = true;

    // A cell scrolled partly out of view scrolls back in, with one request for both axes.
    if (pane === 'main') {
        const request: { left?: number; top?: number } = {};
        if (left < ctx.scrollLeft) {
            request.left = left;
        }
        if (top < ctx.scrollTop) {
            request.top = top;
        }
        if (request.left != null || request.top != null) {
            ctx.scrollRequest = request;
        }
    }

    // A right-click inside the selection keeps it for the menu.
    if (e.button === 2 && inSelection(ctx, row, column)) return;

    ctx.scrolling = true;

    if (ctx.editingCellPosition.length > 0) {
        if (takesFormulaReference(ctx)) {
            // The selection stays as it is: a new one would end the edit.
            pickFormulaRange(ctx, e, cellInput, fxInput, {
                range: cellRange(rows, columns),
                row: rows,
                column: columns,
            });
            return;
        }
        // A refused edit stays open, and the press selects nothing.
        if (!commitEdit(ctx, apply)) return;
    }
    ctx.selectionActive = true;

    // Each arm sets only lines and a focus: normalizeSelection below sets every selection's pixels.
    const pressed = { row: [row, lastRow], column: [column, lastColumn], row_focus: row, column_focus: column };
    if (e.shiftKey) {
        const from = ctx.selections?.at(-1);
        if (
            from &&
            from.top != null &&
            from.left != null &&
            from.height != null &&
            from.width != null &&
            from.row_focus != null &&
            from.column_focus != null
        ) {
            let toRows = extendSelectionGeometry(
                from.top,
                from.height,
                from.row,
                from.row_focus,
                top,
                bottom,
                row,
            ).selected;
            let toColumns = extendSelectionGeometry(
                from.left,
                from.width,
                from.column,
                from.column_focus,
                left,
                right,
                column,
            ).selected;
            const grown = mergeMoveMain(ctx, toColumns, toRows, 0, 0, 0, 0);
            if (grown) [toColumns, toRows] = grown;
            ctx.selections = [...(ctx.selections ?? []).slice(0, -1), { ...from, row: toRows, column: toColumns }];
        }
    } else if (e.ctrlKey || e.metaKey) {
        // Cmd/Ctrl+click on a selected cell deselects it. A duplicate range would collide on the overlay's React key
        // and leave a stuck highlight until reload.
        const selections = ctx.selections;
        const overlapIndex = selections?.findIndex(
            (selection) =>
                row >= selection.row[0] &&
                row <= selection.row[1] &&
                column >= selection.column[0] &&
                column <= selection.column[1],
        );
        if (selections && overlapIndex != null && overlapIndex > -1) {
            // Keep at least one active selection; clicking inside the only one is a no-op
            if (selections.length > 1) ctx.selections = selections.filter((_, at) => at !== overlapIndex);
        } else if (selections) ctx.selections = [...selections, pressed];
    } else {
        ctx.selections = [pressed];
    }

    ctx.selections = normalizeSelection(ctx, ctx.selections);
}

export function handleCellAreaDoubleClick(ctx: Context, e: MouseEvent, cellArea: HTMLElement) {
    if (
        (ctx.editingCellPosition.length > 0 && ctx.picker.rangestart) ||
        ctx.picker.rangedrag_column_start ||
        ctx.picker.rangedrag_row_start ||
        caretTakesRange(ctx)
    ) {
        return;
    }

    const { x, y } = sheetPoint(ctx, e, cellArea);

    // Double-clicking a filter button must not start editing the cell under it
    if (getFilterButtonAtPosition(ctx, x, y) != null) return;

    let row_index = rowLocation(y, ctx.visibledatarow)[2];
    let col_index = colLocation(x, ctx.visibledatacolumn)[2];

    // A tick-box cell changes only through a click on its box, so a double click opens no cell editor.
    if (getCellDataValidation(ctx, row_index, col_index)?.type === 'checkbox') return;

    const merge = mergeBorder(ctx, row_index, col_index);
    if (merge) {
        [, , row_index] = merge.row;
        [, , col_index] = merge.column;
    }

    const focus = ctx.selections?.[0];
    const column_focus = focus?.column_focus;
    const row_focus = focus?.row_focus;
    if (!isNil(column_focus) && !isNil(row_focus) && (column_focus !== col_index || row_focus !== row_index)) {
        row_index = row_focus;
        col_index = column_focus;
    }

    openCellEditor(ctx, row_index, col_index, { caret: 'end' });
}

// True when a selection holds the cell at (row, column). A null row asks about a whole column, and a null column about
// a whole row, which a selection of whole rows or whole columns across it doesn't hold.
function inSelection(ctx: Context, row: number | null, column: number | null): boolean {
    return (
        ctx.selections?.some(
            (selection) =>
                (row == null ? !selection.row_select : row >= selection.row[0] && row <= selection.row[1]) &&
                (column == null
                    ? !selection.column_select
                    : column >= selection.column[0] && column <= selection.column[1]),
        ) ?? false
    );
}

// A real right click and a long press, which has no mouse event, select the same way.
type ContextMenuPoint = { clientX: number; clientY: number; metaKey?: boolean; ctrlKey?: boolean };

export function handleContextMenu(
    ctx: Context,
    point: ContextMenuPoint,
    cellArea: HTMLDivElement,
    area: 'cell' | 'rowHeader' | 'columnHeader' | 'corner',
) {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;

    const { x, y } = sheetPoint(ctx, point, cellArea);

    if (area === 'cell') {
        const [top, bottom, row] = rowLocation(y, ctx.visibledatarow);
        const [left, right, column] = colLocation(x, ctx.visibledatacolumn);
        // A right-click inside the selection keeps it for the menu.
        if (inSelection(ctx, row, column)) return;
        let range: Selection = cellRange([top, bottom, row, row], [left, right, column, column]);
        const grown =
            sheet.merge(row, column) &&
            mergeMoveMain(ctx, [column, column], [row, row], top, bottom - top - 1, left, right - left - 1);
        if (grown) {
            const [columns, rows, mergeTop, height, mergeLeft, width] = grown;
            range = {
                left: mergeLeft,
                width: width - 1,
                top: mergeTop,
                height: height - 1,
                left_move: mergeLeft,
                width_move: width,
                top_move: mergeTop,
                height_move: height,
                row: rows,
                column: columns,
                row_focus: rows[0],
                column_focus: columns[0],
            };
        }
        if ((point.metaKey || point.ctrlKey) && ctx.selections) ctx.selections = [...ctx.selections, range];
        else if (!(point.metaKey || point.ctrlKey)) ctx.selections = [range];
    } else if (area === 'rowHeader') {
        const [start, end, row] = rowLocation(y, ctx.visibledatarow);
        if (inSelection(ctx, row, null)) return;
        ctx.selections = [{ ...wholeLineRange(ctx, 'row', [row, row], start, end - start - 1, row), row_select: true }];
    } else if (area === 'columnHeader') {
        const [start, end, column] = colLocation(x, ctx.visibledatacolumn);
        if (inSelection(ctx, null, column)) return;
        ctx.selections = [
            { ...wholeLineRange(ctx, 'column', [column, column], start, end - start - 1, column), column_select: true },
        ];
    } else if (area === 'corner') {
        selectAll(ctx);
    }
}
