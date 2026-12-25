// The grid's presses on cells. A mousedown selects a cell or a range, extends it with Shift, adds one with ⌘ or Ctrl,
// picks a reference while a formula is being typed, types any other open edit into its cell, or does a painted glyph's
// job, such as ticking a tick box. While a field picks a range it only selects. A double click opens the cell editor,
// and a right click or a long press selects the cell for the context menu. The sheet overlay calls these from its DOM
// handlers.

import { pressClosesMenu } from '@workspace/ui/components/menubar';
import type { Context } from '../context';
import { cellFocus, deselectFloatingObject, getCellDataValidation } from '../modules';
import { mergeBorder } from '../modules/cell';
import { openCellEditor } from '../modules/cell-editor';
import type { CellGlyph } from '../modules/cell-glyph';
import { cellGlyphAt } from '../modules/cell-glyph';
import { getFilterButtonAtPosition } from '../modules/filter';
import { pickFormulaRange, takesFormulaReference } from '../modules/formula-range';
import { showLinkCard } from '../modules/hyperlink';
import { lineAt, sheetPoint } from '../modules/location';
import { cellSelection, extendSelection, extendWholeLines, normalizeSelection, selectAll } from '../modules/selection';
import type { Apply } from '../session';
import type { GlobalCache } from '../types';
import { toggleTickBox } from '../writers/cells';
import { commitEdit } from '../writers/typing';

// A glyph outranks the selection's drag handles, so a handle asks this before its mousedown starts a drag, outside a
// recipe. The press then bubbles to the cell area, whose handleCellAreaMouseDown does the glyph's job.
export function cellGlyphAtPointer(ctx: Context, e: MouseEvent, cellArea: HTMLDivElement): CellGlyph | undefined {
    const { x, y, inside } = sheetPoint(ctx, e, cellArea);
    return inside ? cellGlyphAt(ctx, x, y) : undefined;
}

// Radix closes an open app-bar menu on the pointerdown, so the press notes it here, before the mousedown reads it.
export function notePress(globalCache: GlobalCache): void {
    globalCache.pressClosedMenu = pressClosesMenu();
}

// Swallows the press on the grid that only closes a menu while a formula waits for a reference, and says whether it
// did. It keeps the focus in the editor, as a reference press does, or the caret would go back to the start.
export function swallowMenuPress(ctx: Context, globalCache: GlobalCache, e: MouseEvent): boolean {
    if (!globalCache.pressClosedMenu || !takesFormulaReference(ctx)) return false;
    e.preventDefault();
    return true;
}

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

    // A left press on a painted filter button opens its menu under the button; any other press selects.
    if (e.button === 0 && ctx.filterOptions != null && !ctx.pickingRange) {
        const filterButton = getFilterButtonAtPosition(ctx, x, y);
        if (filterButton != null) {
            ctx.filterContextMenu = {
                // The anchor comes from the press's offset inside the button, so a frozen pane needs no correction.
                x: e.clientX - (x - filterButton.left),
                y: e.clientY - (y - filterButton.top) + filterButton.height,
                col: filterButton.col,
            };
            // A focus that moves on this press would close the menu through its onFocusOutside.
            e.preventDefault();
            return;
        }
    }

    // The pressed cell, or the merge it lies in: its start and end pixels and its first and last line on each axis.
    const [rowStart, rowEnd, rowAt] = lineAt(y, ctx.visibledatarow);
    const [columnStart, columnEnd, columnAt] = lineAt(x, ctx.visibledatacolumn);
    const merge = mergeBorder(ctx, rowAt, columnAt);
    const [top, , row, lastRow] = merge?.row ?? [rowStart, rowEnd, rowAt, rowAt];
    const [left, , column, lastColumn] = merge?.column ?? [columnStart, columnEnd, columnAt, columnAt];

    if (ctx.pickingRange) ctx.linkCard = undefined;
    else showLinkCard(ctx, row, column, false, true);

    // While a cell edit is open the click belongs to the edit, so it fires no glyph. A toggle would write the cell and
    // recalculate behind the formula the user is still typing.
    const firesGlyph = e.button !== 2 && ctx.editingCellPosition.length === 0 && !ctx.pickingRange;
    const glyph = firesGlyph ? cellGlyphAt(ctx, x, y) : undefined;

    if (glyph === 'checkbox') toggleTickBox(ctx, apply, row, column);

    cellFocus(ctx, row, column);

    // cellFocus has just put the list's hidden anchor on this cell, and skips that when editing is not allowed, so a
    // read-only viewer sees the chevron but gets no list.
    if (glyph === 'dropdown' && ctx.allowEdit) ctx.validationListOpen = true;

    // A cell scrolled partly out of view scrolls back in, with one request for both axes.
    if (pane === 'main') {
        const request: { left?: number; top?: number } = {};
        if (left < ctx.scrollLeft) request.left = left;
        if (top < ctx.scrollTop) request.top = top;
        if (request.left != null || request.top != null) ctx.scrollRequest = request;
    }

    // A right-click inside the selection keeps it for the menu.
    if (e.button === 2 && inSelection(ctx, row, column)) return;

    ctx.dragging = true;

    if (ctx.editingCellPosition.length > 0) {
        if (takesFormulaReference(ctx)) {
            // The selection stays as it is: a new one would end the edit.
            pickFormulaRange(ctx, e, cellInput, fxInput, 'cells', row, column);
            return;
        }
        // A refused edit stays open, and the press selects nothing.
        if (!commitEdit(ctx, apply)) return;
    }
    ctx.selectionActive = true;

    // Shift aside, each arm sets only lines and a focus: normalizeSelection below sets every selection's pixels.
    const pressed = { row: [row, lastRow], column: [column, lastColumn], row_focus: row, column_focus: column };
    if (e.shiftKey) {
        extendSelection(ctx, { row, column });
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
            if (selections.length > 1) ctx.selections = selections.filter((_, at) => at !== overlapIndex);
        } else if (selections) ctx.selections = [...selections, pressed];
    } else {
        ctx.selections = [pressed];
    }

    ctx.selections = normalizeSelection(ctx, ctx.selections);
}

export function handleCellAreaDoubleClick(ctx: Context, e: MouseEvent, cellArea: HTMLElement) {
    if (ctx.pickingRange || takesFormulaReference(ctx)) return;

    const { x, y } = sheetPoint(ctx, e, cellArea);

    if (getFilterButtonAtPosition(ctx, x, y) != null) return;

    let row = lineAt(y, ctx.visibledatarow)[2];
    let column = lineAt(x, ctx.visibledatacolumn)[2];

    // A tick-box cell changes only through a click on its box, so a double click opens no cell editor.
    if (getCellDataValidation(ctx, row, column)?.type === 'tickBox') return;

    const merge = mergeBorder(ctx, row, column);
    if (merge) {
        [, , row] = merge.row;
        [, , column] = merge.column;
    }

    const focus = ctx.selections?.[0];
    if (focus?.row_focus != null && focus.column_focus != null) {
        row = focus.row_focus;
        column = focus.column_focus;
    }

    openCellEditor(ctx, row, column, { caret: 'end' });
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
export type ContextMenuPoint = { clientX: number; clientY: number; metaKey?: boolean; ctrlKey?: boolean };

// What a right click lands on: a cell, a row's or a column's header, or the select-all corner.
export type SheetMenuArea = 'cell' | 'row' | 'column' | 'corner';

export function handleContextMenu(
    ctx: Context,
    point: ContextMenuPoint,
    cellArea: HTMLDivElement,
    area: SheetMenuArea,
) {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;

    const { x, y } = sheetPoint(ctx, point, cellArea);

    if (area === 'cell') {
        const row = lineAt(y, ctx.visibledatarow)[2];
        const column = lineAt(x, ctx.visibledatacolumn)[2];
        // A right-click inside the selection keeps it for the menu.
        if (inSelection(ctx, row, column)) return;
        const pressed = cellSelection(ctx, row, column);
        if (!(point.metaKey || point.ctrlKey)) ctx.selections = [pressed];
        else if (ctx.selections) ctx.selections = [...ctx.selections, pressed];
    } else if (area === 'row') {
        const row = lineAt(y, ctx.visibledatarow)[2];
        if (inSelection(ctx, row, null)) return;
        ctx.selections = [{ row: [row, row], column: [0, 0] }];
        extendWholeLines(ctx, 'row', row);
    } else if (area === 'column') {
        const column = lineAt(x, ctx.visibledatacolumn)[2];
        if (inSelection(ctx, null, column)) return;
        ctx.selections = [{ row: [0, 0], column: [column, column] }];
        extendWholeLines(ctx, 'column', column);
    } else if (area === 'corner') {
        selectAll(ctx);
    }
}
