// The keyboard's walk of the selection: an arrow moves the focus cell, Shift with an arrow stretches the range from it,
// and a jump, such as Home or a page key, puts the focus on a cell or spans the range to one. A merge counts as one
// cell, the view scrolls after the cell the walk ends on, and a walk past the grid's end grows it. The key handlers
// call it on the context they are changing, for the selection and for the range a formula picks.

import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import type { Sheet } from '../../engine/book/handle';
import type { Context } from '../context';
import type { Selection } from '../types';
import { reachView } from '../view';
import { mergeBorder, mergeMoveMain } from './cell';
import { freezeOf } from './freeze';
import { normalizeSelection } from './selection';
import { cellRange, rangeBox } from './selection-geometry';

type Axis = 'row' | 'column';

// Selects one cell, or the whole merge it lies in with the merge's first cell the focus, and scrolls it into view.
export function focusCell(ctx: Context, r: number, c: number) {
    const [top, left, bottom, right] = ctx.book.sheet(ctx.currentSheetId)?.merge(r, c) ?? [r, c, r, c];
    ctx.selections = normalizeSelection(ctx, [
        { row: [top, bottom], column: [left, right], row_focus: top, column_focus: left },
    ]);
    scrollToHighlightCell(ctx, top, left);
}

// An arrow key: moves the selection, or the range a formula picks, by `index` cells down or right from its focus. A
// merge counts as one cell, and the walk remembers its line across one.
export function moveHighlightCell(
    ctx: Context,
    position: 'down' | 'right',
    index: number,
    type: 'rangeOfSelect' | 'rangeOfFormula',
) {
    const picking = type === 'rangeOfFormula';
    const last = picking ? ctx.picker.func_selectedrange : ctx.selections?.at(-1);
    if (!last) return;

    let row = last.row_focus ?? last.row[0];
    let column = last.column_focus ?? last.column[0];

    const merge = mergeBorder(ctx, row, column);
    if (merge) {
        // Forward, the walk leaves a merge from its last line along the move and its first line across.
        row = index > 0 && position === 'down' ? merge.row[3] : merge.row[2];
        column = index > 0 && position === 'right' ? merge.column[3] : merge.column[2];
    }

    let x = last.moveXY?.x ?? row;
    let y = last.moveXY?.y ?? column;

    if (position === 'down') {
        row += index;
        x = row;
    } else {
        column += index;
        y = column;
    }

    if (row >= GRID_ROWS || row < 0) {
        row = Math.max(0, Math.min(row, GRID_ROWS - 1));
        x = row;
    }
    if (column >= GRID_COLUMNS || column < 0) {
        column = Math.max(0, Math.min(column, GRID_COLUMNS - 1));
        y = column;
    }
    reachView(ctx, row, column);

    const landed = mergeBorder(ctx, row, column);
    const toRow = picking ? x : row;
    const toColumn = picking ? y : column;
    const rows = landed?.row ?? [x === 0 ? 0 : ctx.visibledatarow[x - 1], ctx.visibledatarow[x], toRow, toRow];
    const columns = landed?.column ?? [
        y === 0 ? 0 : ctx.visibledatacolumn[y - 1],
        ctx.visibledatacolumn[y],
        toColumn,
        toColumn,
    ];

    if (picking) {
        ctx.picker.func_selectedrange = { ...cellRange(rows, columns), moveXY: { x, y } };
        return;
    }
    changeLast(ctx, {
        row: [rows[2], rows[3]],
        column: [columns[2], columns[3]],
        row_focus: rows[2],
        column_focus: columns[2],
        moveXY: { x, y },
    });
    scrollToHighlightCell(ctx, rows[2], columns[2]);
}

// Spans the last range from its focus to row `to.row` or column `to.column`, then grows it over every merge it meets,
// a merged focus's own included; an axis left out keeps its span. The view follows the range's far end.
export function extendFocusTo(ctx: Context, to: { row?: number; column?: number }) {
    const last = ctx.selections?.at(-1);
    const rf = last?.row_focus;
    const cf = last?.column_focus;
    if (!last || rf == null || cf == null) return;
    let rows = to.row == null ? last.row : [Math.min(rf, to.row), Math.max(rf, to.row)];
    let columns = to.column == null ? last.column : [Math.min(cf, to.column), Math.max(cf, to.column)];
    // Only the lines matter here: normalizeSelection sets the pixels again.
    const grown = mergeMoveMain(ctx, columns, rows, 0, 0, 0, 0);
    if (grown) [columns, rows] = grown;
    changeLast(ctx, { row: rows, column: columns });
    scrollToHighlightCell(ctx, to.row ?? -1, to.column ?? -1);
}

// Shift and an arrow key: moves the end away from the focus, of the selection or of the range a formula picks, by
// `index` lines down or right, passing a merge at that end whole. The range then grows over every merge it meets.
export function moveHighlightRange(
    ctx: Context,
    position: 'down' | 'right',
    index: number,
    type: 'rangeOfSelect' | 'rangeOfFormula',
) {
    const picking = type === 'rangeOfFormula';
    const last = picking ? ctx.picker.func_selectedrange : ctx.selections?.at(-1);
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !last || last.row_focus == null || last.column_focus == null) return;

    const axis: Axis = position === 'down' ? 'row' : 'column';
    const lines = axis === 'row' ? last.row : last.column;
    const across = axis === 'row' ? last.column : last.row;
    const focus = axis === 'row' ? last.row_focus : last.column_focus;
    const lastLine = (axis === 'row' ? GRID_ROWS : GRID_COLUMNS) - 1;

    let [first, end] = lines;
    const [focusFirst, focusEnd] = mergeRun(sheet, axis, focus, across, lastLine);
    if (focusFirst > first && focusEnd === end) {
        if (index > 0) first = mergeRun(sheet, axis, first, across, lastLine)[1];
        first += index;
    } else if (focusEnd < end && focusFirst === first) {
        if (index < 0) end = mergeRun(sheet, axis, end, across, lastLine)[0];
        end += index;
    } else if (lineMeetsMerge(sheet, axis, focus, across) || (focus === first && focus === end)) {
        if (index > 0) end += index;
        else first += index;
    }
    first = Math.max(0, Math.min(first, lastLine));
    end = Math.max(0, Math.min(end, lastLine));

    let rows = axis === 'row' ? [first, end] : [last.row[0], last.row[1]];
    let columns = axis === 'column' ? [first, end] : [last.column[0], last.column[1]];
    reachView(ctx, rows[1], columns[1]);
    const box = rangeBox(ctx, rows[0], rows[1], columns[0], columns[1]);
    if (!box) return;
    let { top, height, left, width } = box;
    const grown = mergeMoveMain(ctx, columns, rows, top, height, left, width);
    if (grown) [columns, rows, top, height, left, width] = grown;

    if (picking) {
        ctx.picker.func_selectedrange = {
            left,
            width,
            top,
            height,
            left_move: left,
            width_move: width,
            top_move: top,
            height_move: height,
            row: rows,
            column: columns,
            row_focus: last.row_focus,
            column_focus: last.column_focus,
        };
        return;
    }
    changeLast(ctx, { row: rows, column: columns });
    const [from, to] = axis === 'row' ? rows : columns;
    const far = focus === from ? to : from;
    scrollToHighlightCell(ctx, axis === 'row' ? far : -1, axis === 'row' ? -1 : far);
}

// Whether a row's or a column's stretch of cells, over the lines `across`, meets a merge.
function lineMeetsMerge(sheet: Sheet, axis: Axis, line: number, [from, to]: number[]) {
    return sheet.touchesMerge(axis === 'row' ? [line, from, line, to] : [from, line, to, line]);
}

// The first and last line of the merges that run on from `line`, each one reaching the next, over the lines `across`:
// the line itself where it meets no merge.
function mergeRun(sheet: Sheet, axis: Axis, line: number, across: number[], lastLine: number) {
    if (!lineMeetsMerge(sheet, axis, line, across)) return [line, line];
    const [from, to] = across;
    const mergesAt = (at: number) => sheet.mergesIn(axis === 'row' ? [at, from, at, to] : [from, at, to, at]);
    const firstLine = axis === 'row' ? 0 : 1;

    let first = line;
    for (let at = line; ; at = first - 1) {
        for (const merge of mergesAt(at)) first = Math.min(first, merge[firstLine]);
        if (first === 0 || !lineMeetsMerge(sheet, axis, first - 1, across)) break;
    }
    let end = line;
    for (let at = line; ; at = end + 1) {
        for (const merge of mergesAt(at)) end = Math.max(end, merge[firstLine + 2]);
        if (end >= lastLine || !lineMeetsMerge(sheet, axis, end + 1, across)) break;
    }
    return [first, end];
}

function scrollToHighlightCell(ctx: Context, r: number, c: number) {
    const { scrollLeft, scrollTop } = ctx;
    const winH = ctx.cellmainHeight;
    const winW = ctx.cellmainWidth;

    if (!ctx.book.sheet(ctx.currentSheetId)) return;
    const freeze = freezeOf(ctx);

    // Both axes go into one request, so a keyboard follow scrolls once.
    const request: { left?: number; top?: number } = {};

    if (r >= 0) {
        const freezeH = freeze?.rows && r >= freeze.rows.boundary ? freeze.rows.pos : 0;
        const row = ctx.visibledatarow[r];
        const row_pre = r === 0 ? 0 : ctx.visibledatarow[r - 1];

        if (row - scrollTop - winH + 20 > 0) {
            request.top = row - winH + 20;
        } else if (row_pre - scrollTop - freezeH < 0) {
            const scrollAmount = Math.max(20, freezeH);
            request.top = row_pre - scrollAmount;
        }
    }

    if (c >= 0) {
        const freezeW = freeze?.columns && c >= freeze.columns.boundary ? freeze.columns.pos : 0;
        const col = ctx.visibledatacolumn[c];
        const col_pre = c === 0 ? 0 : ctx.visibledatacolumn[c - 1];

        if (col - scrollLeft - winW + 20 > 0) {
            request.left = col - winW + 20;
        } else if (col_pre - scrollLeft - freezeW < 0) {
            const scrollAmount = Math.max(20, freezeW);
            request.left = col_pre - scrollAmount;
        }
    }

    if (request.left != null || request.top != null) {
        ctx.scrollRequest = request;
    }
}

// The selections with the last one's fields changed, normalized.
function changeLast(ctx: Context, fields: Partial<Selection>) {
    const { selections = [] } = ctx;
    ctx.selections = normalizeSelection(ctx, [
        ...selections.slice(0, -1),
        { ...selections[selections.length - 1], ...fields },
    ]);
}
