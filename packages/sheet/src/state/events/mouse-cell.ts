// The grid's presses on cells. A mousedown selects a cell or a range, extends it with Shift, adds one with ⌘ or Ctrl,
// picks a reference while a formula is being typed, types any other open edit into its cell, or does a painted glyph's
// job, such as ticking a tick box. While a field picks a range it only selects. A double click opens the cell editor,
// and a right click or a long press selects the cell for the context menu. The sheet overlay calls these from its DOM
// handlers.

import { detectPlatform } from '@tanstack/react-hotkeys';
import { pressClosesMenu } from '@workspace/ui/components/menubar';
import type { Context } from '../context';
import { deselectFloatingObject, getCellDataValidation, placeListAnchor } from '../modules';
import { mergeBorder } from '../modules/cell';
import { openCellEditor } from '../modules/cell-editor';
import type { CellGlyph } from '../modules/cell-glyph';
import { cellGlyphAt } from '../modules/cell-glyph';
import { getFilterButtonAtPosition } from '../modules/filter';
import { pickFormulaRange, takesFormulaReference } from '../modules/formula-range';
import { showLinkCard } from '../modules/hyperlink';
import { cellAt, lineAt, sheetPoint } from '../modules/location';
import {
    activeCell,
    cellSelection,
    extendSelection,
    extendWholeLines,
    normalizeSelection,
    selectAll,
} from '../modules/selection';
import type { Apply } from '../session';
import type { GlobalCache, Selection } from '../types';
import { toggleTickBox } from '../writers/cells';
import { commitEdit, restoreEditor, saveEdit } from '../writers/typing';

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
    const firesGlyph = ctx.editingCellPosition.length === 0 && !ctx.pickingRange;
    const glyph = firesGlyph ? cellGlyphAt(ctx, x, y) : undefined;

    if (glyph === 'checkbox') toggleTickBox(ctx, apply, row, column);

    placeListAnchor(ctx, row, column);

    // placeListAnchor skips a grid that may not edit, so a read-only viewer sees the chevron but gets no list.
    if (glyph === 'dropdown' && ctx.allowEdit) ctx.validationListOpen = true;

    // A cell scrolled partly out of view scrolls back in, with one request for both axes.
    if (pane === 'main') {
        const request: { left?: number; top?: number } = {};
        if (left < ctx.scrollLeft) request.left = left;
        if (top < ctx.scrollTop) request.top = top;
        if (request.left != null || request.top != null) ctx.scrollRequest = request;
    }

    if (ctx.editingCellPosition.length > 0) {
        if (takesFormulaReference(ctx)) {
            ctx.dragging = true;
            // The selection stays as it is: a new one would end the edit.
            pickFormulaRange(ctx, e, cellInput, fxInput, 'cells', row, column);
            return;
        }
        // A refused edit stays open, and the press selects nothing.
        if (!commitEdit(ctx, apply)) return;
    }

    // Shift aside, each arm sets only lines and a focus: normalizeSelection below sets every selection's pixels.
    const pressed = { row: [row, lastRow], column: [column, lastColumn], row_focus: row, column_focus: column };
    if (e.shiftKey) {
        extendSelection(ctx, { row, column });
    } else if (e.ctrlKey || e.metaKey) {
        const { selections } = ctx;
        if (!selections) return;
        const held = selections.find((selection) => holds(selection, row, column));
        if (held) {
            if (selections.length > 1) ctx.selections = selections.filter((selection) => selection !== held);
            // No drag starts, as it would stretch the last range from its own focus.
            return;
        }
        ctx.selections = [...selections, pressed];
    } else {
        ctx.selections = [pressed];
    }

    ctx.selections = normalizeSelection(ctx, ctx.selections);
    ctx.dragging = true;
    ctx.selectionActive = true;
}

export function handleCellAreaDoubleClick(ctx: Context, e: MouseEvent, cellArea: HTMLElement) {
    if (ctx.pickingRange || takesFormulaReference(ctx)) return;

    const { x, y } = sheetPoint(ctx, e, cellArea);

    if (getFilterButtonAtPosition(ctx, x, y) != null) return;

    // A tick-box cell changes only through a click on its box, so a double click opens no cell editor.
    const row = lineAt(y, ctx.visibledatarow)[2];
    const column = lineAt(x, ctx.visibledatacolumn)[2];
    if (getCellDataValidation(ctx, row, column)?.type === 'tickBox') return;

    const active = activeCell(ctx);
    const { r, c } = cellAt(ctx, x, y);
    openCellEditor(ctx, active?.row ?? r, active?.column ?? c, { caret: 'end' });
}

// Whether a selection holds the cell at (row, column). A null row asks about a whole column, and a null column about a
// whole row, which a selection of whole rows or whole columns across it doesn't hold.
function holds({ row, column, row_select, column_select }: Selection, r: number | null, c: number | null): boolean {
    return (
        (r === null ? column_select === true : r >= row[0] && r <= row[1]) &&
        (c === null ? row_select === true : c >= column[0] && c <= column[1])
    );
}

function inSelection(ctx: Context, row: number | null, column: number | null): boolean {
    return ctx.selections?.some((selection) => holds(selection, row, column)) ?? false;
}

// A real right click and a long press, which has no mouse event, select the same way.
export type ContextMenuPoint = {
    clientX: number;
    clientY: number;
    metaKey?: boolean;
    ctrlKey?: boolean;
    target?: EventTarget | null;
};

// What a right click lands on: a cell, a row's or a column's header, or the select-all corner.
export type SheetMenuArea = 'cell' | 'row' | 'column' | 'corner';

// Whether a mouse press is one that opens a menu: the right button's, or on a Mac the left one's with Ctrl.
export function isMenuPress({ button, ctrlKey }: { button: number; ctrlKey: boolean }): boolean {
    return button === 2 || (button === 0 && ctrlKey && detectPlatform() === 'mac');
}

// Selects what the press lies on for the menu it opens, and saves an open text first, as a left press does. False where
// no menu opens: a field picks a range, or the edit stays open, as its text is refused or a formula waits for its cells.
export function handleContextMenu(
    ctx: Context,
    apply: Apply,
    point: ContextMenuPoint,
    cellArea: HTMLDivElement,
    area: SheetMenuArea,
): boolean {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return false;
    // A menu opened from the cell editor, by a key or on an open text, is for the selected cell, whatever cell lies there.
    if (point.target instanceof Element && point.target.closest('.sheet-input-box')) return !ctx.pickingRange;

    // Read before the text is saved, as a row that grows with it moves the cells under the pointer.
    const { x, y } = sheetPoint(ctx, point, cellArea);
    const row = lineAt(y, ctx.visibledatarow)[2];
    const column = lineAt(x, ctx.visibledatacolumn)[2];

    if (ctx.editingCellPosition.length > 0) {
        // WebKit moves the caret between the press and the menu, and a formula is read at its caret.
        restoreEditor(ctx);
        if (takesFormulaReference(ctx) || !saveEdit(ctx, apply)) return false;
    }
    deselectFloatingObject(ctx);
    selectForMenu(ctx, point, area, row, column);
    return !ctx.pickingRange;
}

function selectForMenu(ctx: Context, point: ContextMenuPoint, area: SheetMenuArea, row: number, column: number) {
    if (area === 'cell') {
        // A right-click inside the selection keeps it for the menu.
        if (inSelection(ctx, row, column)) return;
        const pressed = cellSelection(ctx, row, column);
        // On a Mac Ctrl makes a click a right click, and adds no range.
        const adds = point.metaKey || (point.ctrlKey && detectPlatform() !== 'mac');
        ctx.selections = adds && ctx.selections ? [...ctx.selections, pressed] : [pressed];
    } else if (area === 'row') {
        if (inSelection(ctx, row, null)) return;
        ctx.selections = [{ row: [row, row], column: [0, 0] }];
        extendWholeLines(ctx, 'row', row);
    } else if (area === 'column') {
        if (inSelection(ctx, null, column)) return;
        ctx.selections = [{ row: [0, 0], column: [column, column] }];
        extendWholeLines(ctx, 'column', column);
    } else if (area === 'corner') {
        selectAll(ctx);
    }
}
