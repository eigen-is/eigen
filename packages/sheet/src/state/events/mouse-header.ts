// A press on the row or column header strip. A plain click selects the whole row or column, Shift takes the whole lines
// from the active cell to the pressed one, and Ctrl or Cmd adds one. While a formula is being edited the press inserts
// a row or column reference into it instead, and any other open edit is typed into its cell first. The header
// components call handleHeaderMouseDown with their axis, and the drag that follows runs through the overlay's
// mouse-move handler.

import type { Context } from '../context';
import { deselectFloatingObject } from '../modules';
import { pickFormulaRange, takesFormulaReference } from '../modules/formula-range';
import { lineAt, sheetPoint } from '../modules/location';
import { extendWholeLines } from '../modules/selection';
import type { Apply } from '../session';
import type { Axis, GlobalCache } from '../types';
import { commitEdit } from '../writers/typing';
import { isMenuPress, swallowMenuPress } from './mouse-cell';

export function handleHeaderMouseDown(
    ctx: Context,
    apply: Apply,
    globalCache: GlobalCache,
    e: MouseEvent,
    cellArea: HTMLDivElement,
    cellInput: HTMLDivElement,
    fxInput: HTMLDivElement | null,
    axis: Axis,
) {
    // The menu a right press opens selects the line itself.
    if (isMenuPress(e) || swallowMenuPress(ctx, globalCache, e)) return;
    deselectFloatingObject(ctx);

    const point = sheetPoint(ctx, e, cellArea);
    const index = axis === 'row' ? lineAt(point.y, ctx.visibledatarow)[2] : lineAt(point.x, ctx.visibledatacolumn)[2];
    // The first cell of the pressed row or column.
    const cell = axis === 'row' ? { row: index, column: 0 } : { row: 0, column: index };

    ctx.dragging = true;

    if (ctx.editingCellPosition.length > 0) {
        if (takesFormulaReference(ctx)) {
            pickFormulaRange(ctx, e, cellInput, fxInput, axis === 'row' ? 'rows' : 'columns', cell.row, cell.column);
            return;
        }
        // A refused edit stays open, and the press selects nothing.
        if (!commitEdit(ctx, apply)) return;
    }

    ctx.selectionActive = true;

    if (!e.shiftKey) {
        const pressed = { row: [cell.row, cell.row], column: [cell.column, cell.column] };
        const held = e.ctrlKey || e.metaKey ? ctx.selections : [];
        ctx.selections = held && [...held, pressed];
    }
    extendWholeLines(ctx, axis, index);
}
