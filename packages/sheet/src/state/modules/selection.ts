// The grid's cell selection: the active cell, normalizing a range around its merges into the pixel boxes the overlay
// draws, the selection of one cell or merge, the last range stretched from its focus, the selected ranges as
// rectangles and the one around them, select all and the status bar's sum and count. The keyboard and mouse handlers
// call it on the context they are changing, and the overlay places a peer's ring by it.

import { numberDisplay } from '@workspace/formula/format';
import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import type { Rect } from '@workspace/lib/sheets/ops';
import { disjoint } from '@workspace/lib/sheets/rect';
import type { Context, GridView } from '../context';
import type { Axis, Selection, SingleRange, TakenRange } from '../types';
import { grownOverMerges, rectOf } from './cell';
import { cellRectAt, lineEdges } from './location';

// The cell the person works in, which a typed key opens and the formula bar shows: the focus of the last range, or the
// first cell of the merge that covers it, as a merge holds its text there. Null without a selection.
export function activeCell(
    ctx: Pick<Context, 'book' | 'currentSheetId' | 'selections'>,
): { row: number; column: number } | null {
    const last = ctx.selections?.at(-1);
    if (!last) return null;
    const focus = focusOf(last);
    const [row, column] = ctx.book.sheet(ctx.currentSheetId)?.merge(focus.row, focus.column) ?? [
        focus.row,
        focus.column,
    ];
    return { row, column };
}

// The cell a range stretches from, where its drag began, which a merge laid over the range can cover.
export function focusOf({ row, column, row_focus, column_focus }: Selection): { row: number; column: number } {
    return { row: row_focus ?? row[0], column: column_focus ?? column[0] };
}

// The selections with their lines whole and their pixel boxes as the view lays them out now. One that changes is a
// new object, as the version before still reads it, and a list in which none changed is the list given.
export function normalizeSelection<T extends readonly Selection[] | undefined>(ctx: GridView, selection: T): T;
export function normalizeSelection(ctx: GridView, selection: readonly Selection[] | undefined) {
    if (!selection) return selection;
    // The pixels a box covers between two edges, a pixel short of the far one.
    const between = (start: number, end: number) => (end - start <= 0 ? 0 : end - start - 1);
    const normalized = selection.map((held): Selection => {
        // A caller may pass a one-cell `[n]`; the missing end becomes `[n, n]`.
        const [firstRow, lastRow = firstRow] = held.row;
        const [firstColumn, lastColumn = firstColumn] = held.column;
        const { row_focus = firstRow, column_focus = firstColumn } = held;
        const focus = cellRectAt(ctx, row_focus, column_focus);
        const [top] = lineEdges(firstRow, ctx.visibledatarow);
        const [left] = lineEdges(firstColumn, ctx.visibledatacolumn);
        const boxes = {
            row_focus,
            column_focus,
            left: focus.left,
            width: between(focus.left, focus.right),
            top: focus.top,
            height: between(focus.top, focus.bottom),
            left_move: left,
            width_move: between(left, ctx.visibledatacolumn[lastColumn]),
            top_move: top,
            height_move: between(top, ctx.visibledatarow[lastRow]),
        };
        const whole = held.row.length === 2 && held.column.length === 2;
        if (whole && Object.entries(boxes).every(([key, value]) => Reflect.get(held, key) === value)) return held;
        return { ...held, row: [firstRow, lastRow], column: [firstColumn, lastColumn], ...boxes };
    });
    return normalized.every((next, at) => next === selection[at]) ? selection : normalized;
}

// The selection a press on one cell makes: the cell, or the whole merge it lies in with the merge's first cell the
// focus, laid out as the view is now. A peer's ring is placed by it too, so it sits where your own selection would.
export function cellSelection(ctx: GridView, r: number, c: number): Selection {
    const [top, left, bottom, right] = ctx.book.sheet(ctx.currentSheetId)?.merge(r, c) ?? [r, c, r, c];
    const [selection] = normalizeSelection(ctx, [
        { row: [top, bottom], column: [left, right], row_focus: top, column_focus: left },
    ]);
    return selection;
}

// A selection over other lines. Whole columns stay whole only while the new rows still hold all the old ones, and whole
// rows while the new columns do.
export function reshaped(held: Selection, row: number[], column: number[]): Selection {
    const holds = (next: number[], old: number[]) => next[0] <= old[0] && next[1] >= old[1];
    return {
        ...held,
        row,
        column,
        ...(held.row_select && { row_select: holds(column, held.column) }),
        ...(held.column_select && { column_select: holds(row, held.row) }),
    };
}

// The lines from a range's focus to row `to.row` or column `to.column`, grown over every merge they meet, a merged
// focus's own included. An axis left out keeps its span.
export function stretched(ctx: GridView, range: Selection, to: { row?: number; column?: number }): SingleRange {
    const { row, column, row_focus = row[0], column_focus = column[0] } = range;
    return grownOverMerges(ctx, {
        row: to.row == null ? row : [Math.min(row_focus, to.row), Math.max(row_focus, to.row)],
        column: to.column == null ? column : [Math.min(column_focus, to.column), Math.max(column_focus, to.column)],
    });
}

export function extendSelection(ctx: Context, to: { row?: number; column?: number }) {
    const last = ctx.selections?.at(-1);
    if (!last) return;
    const { row, column } = stretched(ctx, last, to);
    replaceLast(ctx, reshaped(last, row, column));
}

// Spans whole rows, or whole columns, from the last range's focus to `line`, every line across that the grid lays out
// now. They grow over no merge, as in Google Sheets, or a delete would take lines the person never pressed.
export function extendWholeLines(ctx: Context, axis: Axis, line: number) {
    const last = ctx.selections?.at(-1);
    if (!last) return;
    const focus = focusOf(last)[axis];
    const lines = [Math.min(focus, line), Math.max(focus, line)];
    const whole =
        axis === 'row'
            ? { row: lines, column: [0, ctx.visibledatacolumn.length - 1] }
            : { row: [0, ctx.visibledatarow.length - 1], column: lines };
    replaceLast(ctx, { ...last, ...whole, row_select: axis === 'row', column_select: axis === 'column' });
}

export function replaceLast(ctx: Context, selection: Selection) {
    ctx.selections = normalizeSelection(ctx, [...(ctx.selections ?? []).slice(0, -1), selection]);
}

// The selected ranges, a whole row or column to the grid's end, as Excel formats one.
export function selectedRanges(ctx: Pick<Context, 'selections'>): Rect[] {
    return (ctx.selections ?? []).map(({ row, column, row_select, column_select }) => [
        row[0],
        column[0],
        column_select ? GRID_ROWS - 1 : row[1],
        row_select ? GRID_COLUMNS - 1 : column[1],
    ]);
}

// The smallest rectangle that holds every range.
export function rectAround(ranges: readonly SingleRange[]): Rect {
    return [
        Math.min(...ranges.map(({ row }) => row[0])),
        Math.min(...ranges.map(({ column }) => column[0])),
        Math.max(...ranges.map(({ row }) => row[1])),
        Math.max(...ranges.map(({ column }) => column[1])),
    ];
}

export function selectAll(ctx: Context) {
    if (!ctx.book.sheet(ctx.currentSheetId)) return;

    ctx.selectionActive = false;
    ctx.selections = normalizeSelection(ctx, [
        {
            row: [0, ctx.visibledatarow.length - 1],
            column: [0, ctx.visibledatacolumn.length - 1],
            row_focus: 0,
            column_focus: 0,
            row_select: true,
            column_select: true,
        },
    ]);
}

// A selection as an action takes it to act on later, without the pixel boxes and the focus.
export function takenRange({ row, column, row_select, column_select }: Selection): TakenRange {
    return { row, column, row_select, column_select };
}

// Whether two of the selected ranges share a cell.
export function selectionsOverlap(ctx: Context) {
    return !disjoint((ctx.selections ?? []).map(rectOf));
}

// The status bar's figures over the shown cells of the selection: every value counts, and a number that is not a date
// sums.
export function calcSelectionInfo(ctx: Pick<Context, 'book' | 'currentSheetId' | 'selections'>) {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    let numberCount = 0;
    let count = 0;
    let sum = 0;
    let max = -Infinity;
    let min = Infinity;
    if (sheet) {
        for (const range of ctx.selections ?? []) {
            for (const { r, c } of sheet.values(rectOf(range))) {
                const value = sheet.value(r, c);
                if (sheet.isRowOut(r) || sheet.column(c).hidden || value === null) continue;
                count += 1;
                if (typeof value !== 'number' || sheet.date(r, c) !== null) continue;
                sum += value;
                max = Math.max(value, max);
                min = Math.min(value, min);
                numberCount += 1;
            }
        }
    }
    const shown = (figure: number) => numberDisplay(figure, '0.00');
    return {
        numberCount,
        count,
        sum: shown(sum),
        max: shown(max),
        min: shown(min),
        average: shown(sum / numberCount),
    };
}
