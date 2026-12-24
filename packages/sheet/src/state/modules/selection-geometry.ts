// The pixel boxes of a range on the grid: of one cell or merge, of whole rows or columns, of a rect of lines, and
// how a press stretches a range along one axis. The pointer handlers and the keyboard walk build the selection and
// the range a formula picks from them.

import { isNumber } from 'es-toolkit/compat';
import type { Context } from '../context';
import type { PickedRange } from '../types';

export function rangeBox(
    ctx: Pick<Context, 'visibledatarow' | 'visibledatacolumn'>,
    r1: number,
    r2: number,
    c1: number,
    c2: number,
) {
    const row = ctx.visibledatarow[r2];
    const rowTop = r1 === 0 ? 0 : ctx.visibledatarow[r1 - 1];
    const col = ctx.visibledatacolumn[c2];
    const columnLeft = c1 === 0 ? 0 : ctx.visibledatacolumn[c1 - 1];

    if (isNumber(row) && isNumber(rowTop) && isNumber(col) && isNumber(columnLeft)) {
        return {
            left: columnLeft,
            width: col - columnLeft - 1,
            top: rowTop,
            height: row - rowTop - 1,
        };
    }
    return null;
}

// One cell or one merge as a range with its pixel boxes. `rows` and `columns` are its start and end pixels and its
// first and last line, as mergeBorder gives them.
export function cellRange(rows: number[], columns: number[]): PickedRange {
    const [top, bottom, row, lastRow] = rows;
    const [left, right, column, lastColumn] = columns;
    return {
        left,
        width: right - left - 1,
        top,
        height: bottom - top - 1,
        left_move: left,
        width_move: right - left - 1,
        top_move: top,
        height_move: bottom - top - 1,
        row: [row, lastRow],
        column: [column, lastColumn],
        row_focus: row,
        column_focus: column,
    };
}

// Whole rows or whole columns as a range: `lines` along the axis from pixel `start` over `size` pixels, and every line
// across. Its focus is the first cell of line `focus`.
export function wholeLineRange(
    ctx: Context,
    axis: 'row' | 'column',
    lines: number[],
    start: number,
    size: number,
    focus: number,
): PickedRange {
    const across = axis === 'row' ? ctx.visibledatacolumn : ctx.visibledatarow;
    const last = across.length - 1;
    const firstSize = across[0] - 1;
    const allSize = across[last] - 1;
    if (axis === 'row') {
        return {
            left: 0,
            width: firstSize,
            top: start,
            height: size,
            left_move: 0,
            width_move: allSize,
            top_move: start,
            height_move: size,
            row: lines,
            column: [0, last],
            row_focus: focus,
            column_focus: 0,
        };
    }
    return {
        left: start,
        width: size,
        top: 0,
        height: firstSize,
        left_move: start,
        width_move: size,
        top_move: 0,
        height_move: allSize,
        row: [0, last],
        column: lines,
        row_focus: 0,
        column_focus: focus,
    };
}

// The range along one axis from the anchor's line `focus` to the line `index` a press or a drag is on, in order. The
// anchor covers `anchorSpan` pixels from `anchorStart`, and the line at `index` runs from pixel `start` to `end`.
export function extendSelectionGeometry(
    anchorStart: number,
    anchorSpan: number,
    focus: number,
    start: number,
    end: number,
    index: number,
): { start: number; span: number; selected: number[] } {
    // By line, not by pixel: a merged anchor starts at the merge's edge, a hidden one where the next line does.
    if (index < focus) return { start, span: anchorStart + anchorSpan - start, selected: [index, focus] };
    return { start: anchorStart, span: end - anchorStart - 1, selected: [focus, index] };
}
