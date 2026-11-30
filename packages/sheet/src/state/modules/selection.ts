// The grid's cell selection: normalizing a range around its merges, moving and stretching the highlight with the
// keyboard, select all and the status bar's sum and count. The keyboard and mouse handlers call it on the context
// they are changing, for the selection and for the range a formula picks.

import { numberDisplay } from '@workspace/formula/format';
import type { Sheet } from '../../engine/book/handle';
import type { Context } from '../context';
import type { Selection } from '../types';
import { mergeBorder, mergeMoveMain } from './cell';
import { freezeOf } from './freeze';
import { cellRange, rangeBox } from './selection-geometry';

type Axis = 'row' | 'column';

export function normalizeSelection<T extends Selection[] | undefined>(ctx: Context, selection: T): T {
    if (!selection) return selection;

    for (let i = 0; i < selection.length; i += 1) {
        const r1 = selection[i].row[0];
        // A caller may pass a one-cell `[n]`; the missing end becomes `[n, n]`.
        const r2 = selection[i].row[1] ?? r1;
        const c1 = selection[i].column[0];
        const c2 = selection[i].column[1] ?? c1;

        const rf = selection[i].row_focus ?? r1;
        const cf = selection[i].column_focus ?? c1;

        const row = ctx.visibledatarow[r2];
        const row_pre = r1 - 1 === -1 ? 0 : ctx.visibledatarow[r1 - 1];
        const col = ctx.visibledatacolumn[c2];
        const col_pre = c1 - 1 === -1 ? 0 : ctx.visibledatacolumn[c1 - 1];

        let row_f = ctx.visibledatarow[rf];
        let row_pre_f = rf - 1 === -1 ? 0 : ctx.visibledatarow[rf - 1];
        let col_f = ctx.visibledatacolumn[cf];
        let col_pre_f = cf - 1 === -1 ? 0 : ctx.visibledatacolumn[cf - 1];

        const merge = mergeBorder(ctx, rf, cf);
        if (merge) {
            [row_pre_f, row_f] = merge.row;
            [col_pre_f, col_f] = merge.column;
        }

        selection[i].row = [r1, r2];
        selection[i].column = [c1, c2];

        selection[i].row_focus = rf;
        selection[i].column_focus = cf;

        selection[i].left = col_pre_f;
        selection[i].width = col_f - col_pre_f <= 0 ? 0 : col_f - col_pre_f - 1;
        selection[i].top = row_pre_f;
        selection[i].height = row_f - row_pre_f <= 0 ? 0 : row_f - row_pre_f - 1;

        selection[i].left_move = col_pre;
        selection[i].width_move = col - col_pre <= 0 ? 0 : col - col_pre - 1;
        selection[i].top_move = row_pre;
        selection[i].height_move = row - row_pre <= 0 ? 0 : row - row_pre - 1;
    }
    return selection;
}

export function selectAll(ctx: Context) {
    if (!ctx.book.sheet(ctx.currentSheetId)) return;

    ctx.selectionActive = false;

    ctx.selections = [
        {
            row: [0, ctx.visibledatarow.length - 1],
            column: [0, ctx.visibledatacolumn.length - 1],
            row_focus: 0,
            column_focus: 0,
            row_select: true,
            column_select: true,
        },
    ];

    normalizeSelection(ctx, ctx.selections);
}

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

    const lastRow = ctx.visibledatarow.length - 1;
    if (row > lastRow || row < 0) {
        row = Math.max(0, Math.min(row, lastRow));
        x = row;
    }
    const lastColumn = ctx.visibledatacolumn.length - 1;
    if (column > lastColumn || column < 0) {
        column = Math.max(0, Math.min(column, lastColumn));
        y = column;
    }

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
    last.row = [rows[2], rows[3]];
    last.column = [columns[2], columns[3]];
    last.row_focus = rows[2];
    last.column_focus = columns[2];
    last.moveXY = { x, y };
    normalizeSelection(ctx, ctx.selections);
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
    last.row = rows;
    last.column = columns;
    normalizeSelection(ctx, ctx.selections);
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
    const lastLine = (axis === 'row' ? ctx.visibledatarow : ctx.visibledatacolumn).length - 1;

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
    last.row = rows;
    last.column = columns;
    normalizeSelection(ctx, ctx.selections);
    const [from, to] = axis === 'row' ? last.row : last.column;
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
        const row_pre = r - 1 === -1 ? 0 : ctx.visibledatarow[r - 1];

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
        const col_pre = c - 1 === -1 ? 0 : ctx.visibledatacolumn[c - 1];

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

export function selectTitlesMap(rangeMap: Record<string, number>, range1: number, range2: number) {
    for (let i = range1; i <= range2; i += 1) {
        rangeMap[i] ??= 0;
    }
    return rangeMap;
}

// The lines a map holds as runs of adjoining lines, each run in order.
export function selectTitlesRange(map: Record<string, number>) {
    const runs: number[][] = [];
    for (const line of Object.keys(map)
        .map(Number)
        .sort((a, b) => a - b)) {
        const run = runs.at(-1);
        if (run && run[run.length - 1] === line - 1) run.push(line);
        else runs.push([line]);
    }
    return runs;
}

// Whether two of the selected ranges share a cell.
export function selectIsOverlap(ctx: Context) {
    const ranges = ctx.selections ?? [];
    return ranges.some((a, at) =>
        ranges
            .slice(at + 1)
            .some(
                (b) =>
                    a.row[0] <= b.row[1] &&
                    b.row[0] <= a.row[1] &&
                    a.column[0] <= b.column[1] &&
                    b.column[0] <= a.column[1],
            ),
    );
}

// The status bar's figures over the shown cells of the selection: every value counts, and a number that is not a date
// sums.
export function calcSelectionInfo(ctx: Context) {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    let numberC = 0;
    let count = 0;
    let sum = 0;
    let max = -Infinity;
    let min = Infinity;
    if (sheet) {
        for (const { row, column } of ctx.selections ?? []) {
            for (const { r, c } of sheet.values([row[0], column[0], row[1], column[1]])) {
                const value = sheet.value(r, c);
                if (sheet.isRowOut(r) || sheet.column(c).hidden || value === null) continue;
                count += 1;
                if (typeof value !== 'number' || sheet.date(r, c) !== null) continue;
                sum += value;
                max = Math.max(value, max);
                min = Math.min(value, min);
                numberC += 1;
            }
        }
    }
    const average = numberDisplay(sum / numberC, '0.00');
    const sumStr = numberDisplay(sum, '0.00');
    const maxStr = numberDisplay(max, '0.00');
    const minStr = numberDisplay(min, '0.00');
    return { numberC, count, sum: sumStr, max: maxStr, min: minStr, average };
}
