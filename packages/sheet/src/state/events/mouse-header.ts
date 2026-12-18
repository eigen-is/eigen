// A press on the row or column header strip. A plain click selects the whole row or column, Shift extends
// the last selection and Ctrl or Cmd adds one; while a formula is being edited the press inserts a row or
// column reference into it instead, and any other open edit is typed into its cell first. The header components
// call handleHeaderMouseDown with their axis, and the drag that follows runs through the overlay's mouse-move handler.

import type { Context } from '../context';
import { deselectFloatingObject } from '../modules';
import { mergeMoveMain } from '../modules/cell';
import { pickFormulaRange, takesFormulaReference } from '../modules/formula-range';
import { colLocation, rowLocation, sheetPoint } from '../modules/location';
import { reshaped } from '../modules/selection';
import { extendSelectionGeometry, wholeLineRange } from '../modules/selection-geometry';
import type { Apply } from '../session';
import type { GlobalCache, Selection } from '../types';
import { commitEdit } from '../writers/typing';
import { swallowMenuPress } from './mouse-cell';

export function handleHeaderMouseDown(
    ctx: Context,
    apply: Apply,
    globalCache: GlobalCache,
    e: MouseEvent,
    cellArea: HTMLDivElement,
    cellInput: HTMLDivElement,
    fxInput: HTMLDivElement | null,
    axis: 'row' | 'column',
) {
    if (swallowMenuPress(ctx, globalCache, e)) return;
    deselectFloatingObject(ctx);

    const point = sheetPoint(ctx, e, cellArea);
    const line =
        axis === 'row' ? rowLocation(point.y, ctx.visibledatarow) : colLocation(point.x, ctx.visibledatacolumn);
    const [start, end, index] = line;
    const lastAcross = (axis === 'row' ? ctx.visibledatacolumn : ctx.visibledatarow).length - 1;

    // A right-click inside a selection of whole lines keeps it, for the menu it opens.
    if (
        e.button === 2 &&
        ctx.selections?.some((selection) => {
            const [along, across] =
                axis === 'row' ? [selection.row, selection.column] : [selection.column, selection.row];
            return index >= along[0] && index <= along[1] && across[0] === 0 && across[1] === lastAcross;
        })
    ) {
        return;
    }

    ctx.scrolling = true;

    if (ctx.editingCellPosition.length > 0) {
        if (takesFormulaReference(ctx)) {
            // The reference takes every row or column a merge on the pressed line reaches. mergeMoveMain grows `lines`
            // in place.
            const lines = [index, index];
            let from = start;
            let size = end - start - 1;
            if (axis === 'row') {
                const grown = mergeMoveMain(ctx, [0, lastAcross], lines, from, size, 0, 0);
                if (grown) [, , from, size] = grown;
            } else {
                const grown = mergeMoveMain(ctx, lines, [0, lastAcross], 0, 0, from, size);
                if (grown) [, , , , from, size] = grown;
            }
            const range = wholeLineRange(ctx, axis, lines, from, size, index);
            pickFormulaRange(
                ctx,
                e,
                cellInput,
                fxInput,
                axis === 'row' ? { range, row: line } : { range, column: line },
            );
            return;
        }
        // A refused edit stays open, and the press selects nothing.
        if (!commitEdit(ctx, apply)) return;
    }

    if (axis === 'row') ctx.rowsSelected = true;
    else ctx.colsSelected = true;

    if (e.shiftKey) {
        const last = ctx.selections?.at(-1);
        if (!last) return;
        let moved: Selection;
        if (axis === 'row') {
            if (last.top == null || last.height == null || last.row_focus == null) return;
            const to = extendSelectionGeometry(last.top, last.height, last.row, last.row_focus, start, end, index);
            moved = { ...reshaped(last, to.selected, last.column), top_move: to.start, height_move: to.span };
        } else {
            if (last.left == null || last.width == null || last.column_focus == null) return;
            const to = extendSelectionGeometry(
                last.left,
                last.width,
                last.column,
                last.column_focus,
                start,
                end,
                index,
            );
            moved = { ...reshaped(last, last.row, to.selected), left_move: to.start, width_move: to.span };
        }
        ctx.selections = [...(ctx.selections ?? []).slice(0, -1), moved];
        return;
    }

    const whole = wholeLineRange(ctx, axis, [index, index], start, end - start - 1, index);
    const selection = axis === 'row' ? { ...whole, row_select: true } : { ...whole, column_select: true };
    if (e.ctrlKey || e.metaKey) {
        if (ctx.selections) ctx.selections = [...ctx.selections, selection];
    } else {
        ctx.selections = [selection];
        ctx.selectionActive = true;
    }
}
