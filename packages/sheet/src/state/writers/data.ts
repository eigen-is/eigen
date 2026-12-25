// The writers of a sheet's data tools: a sort of the selection or of a range by its keys, and the filter made, cleared
// and set on a column. The menus and their dialogs call them. A sort orders by computed values, so it hands the worker
// an intent; a filter's writer reads what the screen shows and applies one batch, such as the filter's one record.

import type { FilterColumnRecord, Rect, Span } from '@workspace/lib/sheets/ops';
import { intersect } from '@workspace/lib/sheets/rect';
import type { SortKey } from '../../engine/book/derive';
import { regionAround } from '../../engine/region';
import type { Context } from '../context';
import { rectOf } from '../modules/cell';
import { normalizeSelection } from '../modules/selection';
import type { Apply, Derive } from '../session';

// The menus' Ascending and Descending: the one selected range, by its first column.
export function sortSelection(ctx: Context, derive: Derive, ascending: boolean): void {
    if (ctx.selections?.length !== 1) return;
    const [range] = ctx.selections;
    sortRange(ctx, derive, rectOf(range), [{ column: range.column[0], ascending }]);
}

// Sorts the rows of `range` by its keys, below its first row when that row is a header. The rows past the last the
// sheet uses hold nothing to sort, so a whole column sorts its data alone.
export function sortRange(ctx: Context, derive: Derive, range: Rect, keys: readonly SortKey[], header = false): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;
    const { lastRow, lastColumn } = sheet.extent();
    const rect = intersect([range[0] + (header ? 1 : 0), range[1], range[2], range[3]], [0, 0, lastRow, lastColumn]);
    if (!rect || rect[0] === rect[2]) return;
    // A merged cell cannot move with its row, as in Excel.
    if (sheet.touchesMerge(rect)) {
        ctx.warning = "A range with merged cells can't be sorted.";
        return;
    }
    derive({ kind: 'sort', sheet: sheet.id, rect, keys });
}

// Filters the selected range grown to its data, as Google Sheets does: a cell takes its table, and one row is a header
// over the rows of its table below. A filter replaces the sheet's one and becomes the selection.
export function createFilter(ctx: Context, apply: Apply): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const last = ctx.selections?.length === 1 ? ctx.selections[0] : undefined;
    if (!sheet || !last) return;
    const [r1, r2] = last.row;
    const [c1, c2] = last.column;
    let rect: Rect = [r1, c1, r2, c2];
    if (r1 === r2) {
        const [top, left, bottom, right] = regionAround(sheet, rect);
        rect = c1 === c2 ? [top, left, bottom, right] : [r1, c1, bottom, c2];
    }
    const id = crypto.randomUUID();
    if (!apply([{ kind: 'record', sheet: sheet.id, type: 'filter', id, set: { rect }, whole: 1 }])) return;
    ctx.selections = normalizeSelection(ctx, [{ ...last, row: [rect[0], rect[2]], column: [rect[1], rect[3]] }]);
}

// Takes the sheet's filter away, its columns with it, so every row it hid shows again.
export function clearFilter(ctx: Context, apply: Apply): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const [id] = sheet?.records('filter').keys() ?? [];
    if (!sheet || id === undefined) return;
    apply([{ kind: 'record', sheet: sheet.id, type: 'filter', id }]);
    ctx.filterContextMenu = undefined;
}

// Sets what the filter hides on one column: the rows `hidden`, and the condition that chose them, if one did. A column
// that hides nothing by no condition holds no filter.
export function filterColumn(
    ctx: Context,
    apply: Apply,
    column: number,
    hidden: readonly number[],
    condition?: FilterColumnRecord['condition'],
): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const [filter] = sheet?.records('filter').keys() ?? [];
    if (!sheet || filter === undefined) return;
    const held = [...sheet.records('filterColumn')].find(([, record]) => record.column === column)?.[0];
    if (hidden.length === 0 && !condition) {
        if (held !== undefined) apply([{ kind: 'record', sheet: sheet.id, type: 'filterColumn', id: held }]);
        return;
    }
    const rows: Span[] = [];
    for (const row of [...new Set(hidden)].sort((a, b) => a - b)) {
        const run = rows.at(-1);
        if (run && run[1] === row - 1) rows[rows.length - 1] = [run[0], row];
        else rows.push([row, row]);
    }
    const set: FilterColumnRecord = { filter, column, rows, ...(condition && { condition }) };
    const id = held ?? crypto.randomUUID();
    apply([{ kind: 'record', sheet: sheet.id, type: 'filterColumn', id, set, whole: 1 }]);
}
