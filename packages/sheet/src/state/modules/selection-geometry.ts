// The pixel boxes of a range on the grid: of one cell or merge, of whole rows or columns, of a rect of lines, and
// how a press stretches a range along one axis. The pointer handlers and the keyboard walk build the selection and
// the range a formula picks from them.

import { isNumber } from 'es-toolkit/compat';
import type { Context } from '../context';
import type { PickedRange } from '../types';

export function rangeBox(ctx: Context, r1: number, r2: number, c1: number, c2: number) {
    const row = ctx.visibledatarow[r2];
    const row_pre = r1 - 1 === -1 ? 0 : ctx.visibledatarow[r1 - 1];
    const col = ctx.visibledatacolumn[c2];
    const col_pre = c1 - 1 === -1 ? 0 : ctx.visibledatacolumn[c1 - 1];

    if (isNumber(row) && isNumber(row_pre) && isNumber(col) && isNumber(col_pre)) {
        return {
            left: col_pre,
            width: col - col_pre - 1,
            top: row_pre,
            height: row - row_pre - 1,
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

// Extends a selection along one axis from the anchor's start and span to the hit cell's edges and index, returning the
// new start, span and [start, end] indexes. It also clamps the anchor's index `range` toward its `focus`, in place.
export function extendSelectionGeometry(
    pos: number,
    span: number,
    range: number[],
    focus: number,
    pre: number,
    end: number,
    index: number,
): { start: number; span: number; selected: number[] } {
    if (pos > pre) {
        if (range[1] > focus) {
            range[1] = focus;
        }
        return { start: pre, span: pos + span - pre, selected: [index, range[1]] };
    }
    if (pos === pre) {
        return { start: pre, span: pos + span - pre, selected: [index, range[0]] };
    }
    if (range[0] < focus) {
        range[0] = focus;
    }
    return { start: pos, span: end - pos - 1, selected: [range[0], index] };
}
