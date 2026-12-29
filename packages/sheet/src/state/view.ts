// What the grid's view owes to the book: which sheet is on screen, and that sheet's geometry, laid out from the lines
// the book holds and grown past them as the selection or the scroll goes on. A scroll tick moves the scroll bus, which
// the headers and the canvas follow outside React. settleView runs for every version of the book, whoever made it,
// with what it changed, such as a load's everything or a recalc's cells: the rule counts, rule answers and chart
// drawings that read a change are dropped, and a version that changed more than values, or wrote one past the lines
// laid out, lays the view out anew.

import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import { SHEET_DEFAULT_COL_WIDTH, SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import type { Span } from '@workspace/lib/sheets/ops';
import { isEqual } from 'es-toolkit';
import type { Sheet } from '../engine/book/handle';
import type { ChangedCells } from '../engine/book/value-view';
import { DEFAULT_SHEET_COLUMN_COUNT, DEFAULT_SHEET_ROW_COUNT } from '../engine/defaults';
import type { Context } from './context';
import { closeCellEditor } from './modules/cell-editor';
import { forgetChartDrawings } from './modules/chart';
import { forgetRules } from './modules/condition-format';
import { createFilterOptions } from './modules/filter';
import { focusOf, normalizeSelection } from './modules/selection';
import type { GlobalCache } from './types';

type Runs = ReturnType<Sheet['lines']>;

// What a version changed: the cells it names, or 'all' when it moved cells, as lines, a sheet-list change, a sort or a
// cut-paste move do. A filter moves none.
export type Changed = 'all' | ChangedCells;

// The most rectangles the changes since a paint are kept as: more are taken for everything.
const MOST_CHANGED = 256;

// What two versions in turn changed.
export function bothChanged(first: Changed, then: Changed): Changed {
    if (first === 'all' || then === 'all' || first.length + then.length > MOST_CHANGED) return 'all';
    return [...first, ...then];
}

// A version that moved no cell can still change what the layout reads: a record, a filter's rows or the bands' extent.
export function settleView(ctx: Context, changed: Changed, laysOut: boolean): void {
    forgetRules(ctx, changed);
    forgetChartDrawings(ctx.book, changed);
    if (!laysOut && !outgrown(ctx)) return;
    settleCurrentSheet(ctx);
    layOut(ctx);
}

// Whether the sheet on screen uses a cell past the lines laid out, as after a long paste.
function outgrown(ctx: Context): boolean {
    const used = ctx.book.sheet(ctx.currentSheetId)?.extent();
    return (
        used !== undefined &&
        (used.lastRow >= ctx.visibledatarow.length || used.lastColumn >= ctx.visibledatacolumn.length)
    );
}

// A load, a delete or a hide can take away the sheet on screen.
function settleCurrentSheet(ctx: Context): void {
    if (isShown(ctx.book.sheet(ctx.currentSheetId))) return;
    const next = firstVisibleSheetId(ctx);
    if (next !== undefined) changeSheet(ctx, next);
}

export function firstVisibleSheetId(ctx: Context, excludeId?: string): string | undefined {
    return ctx.book.sheets().find((sheet) => isShown(sheet) && sheet.id !== excludeId)?.id;
}

export function isShown(sheet: Sheet | undefined): boolean {
    return sheet !== undefined && sheet.fields.hide === undefined;
}

// Every switch of the sheet on screen: it closes the cell editor, keeps what this tab had on the sheet it leaves and
// lays the new sheet out in the same step, so no frame mixes two sheets.
export function changeSheet(ctx: Context, id: string): void {
    if (id === ctx.currentSheetId || !isShown(ctx.book.sheet(id))) return;

    ctx.sheetViewRecord = {
        ...ctx.sheetViewRecord,
        [ctx.currentSheetId]: {
            scrollLeft: ctx.scrollLeft,
            scrollTop: ctx.scrollTop,
            selections: ctx.selections,
        },
    };
    closeCellEditor(ctx);
    endCellDrags(ctx);
    ctx.rowsFreezeDragging = false;
    ctx.colsFreezeDragging = false;
    ctx.selectionActive = false;
    ctx.activeObject = undefined;
    ctx.currentSheetId = id;
    const record = ctx.sheetViewRecord[id];
    ctx.scrollLeft = record?.scrollLeft ?? 0;
    ctx.scrollTop = record?.scrollTop ?? 0;
    ctx.scrollRequest = { left: ctx.scrollLeft, top: ctx.scrollTop };
    ctx.selections = record?.selections;
    ctx.formulaRangeSelections = [];
    layOut(ctx);
}

// A drag of cells, a fill, a line resize and an open list write the cells they began on, where other cells may stand
// now, so they end. The release of the mouse still takes the preview away.
export function endCellDrags(ctx: Context): void {
    ctx.cellSelectMoving = false;
    ctx.cellSelectExtending = false;
    ctx.rowsResizing = false;
    ctx.colsResizing = false;
    ctx.validationListOpen = false;
}

// A move about to select line `row` or `column` past the grid laid out, or a scroll that shows the room past its last
// line, lays the view out again on a grid that holds them.
export function reachView(ctx: Context, row = 0, column = 0): void {
    const { visibledatarow: rows, visibledatacolumn: columns, scrollTop, scrollLeft } = ctx;
    const inside = row < rows.length && column < columns.length;
    const scrolledIn =
        scrollTop + ctx.cellmainHeight <= (rows.at(-1) ?? 0) && scrollLeft + ctx.cellmainWidth <= (columns.at(-1) ?? 0);
    if (!inside || !scrolledIn) layOut(ctx, row, column);
}

// The offsets go on the scroll bus, outside the Context, so no reader renders for a tick. True when the tick reached
// the end of the axis it moved on, so the view grows past it.
export function followScroll(cache: GlobalCache, area: HTMLElement): boolean {
    const grows =
        (area.scrollTop > cache.scrollTop && area.scrollTop + area.clientHeight >= area.scrollHeight - 1) ||
        (area.scrollLeft > cache.scrollLeft && area.scrollLeft + area.clientWidth >= area.scrollWidth - 1);
    cache.scrollLeft = area.scrollLeft;
    cache.scrollTop = area.scrollTop;
    for (const follow of cache.scrollListeners) follow();
    return grows;
}

// The current sheet's geometry, gridlines, selection and filter boxes. Excel's grid has no end, so the view's grows
// past the sheet's to every selection, the line `row` or `column` a move selects and a screen past the scroll. A whole
// row or column ends where the grid does, so along its length only its focus counts.
function layOut(ctx: Context, row = 0, column = 0): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;
    const { defaultRowHeight, defaultColWidth, grid } = sheet.fields;
    ctx.defaultrowlen = defaultRowHeight ?? SHEET_DEFAULT_ROW_HEIGHT;
    ctx.defaultcollen = defaultColWidth ?? SHEET_DEFAULT_COL_WIDTH;
    ctx.showGridLines = grid !== 0;

    const shown = shownGrid(sheet);
    const selections = ctx.selections ?? [];
    const rows = Math.max(
        shown.rows,
        row + 1,
        ...selections.map((held) => (held.column_select ? focusOf(held).row : (held.row.at(-1) ?? 0)) + 1),
    );
    const columns = Math.max(
        shown.columns,
        column + 1,
        ...selections.map((held) => (held.row_select ? focusOf(held).column : (held.column.at(-1) ?? 0)) + 1),
    );
    const filtered = [...sheet.records('filterColumn').values()].flatMap((filter) => filter.rows);
    const rowReach = ctx.scrollTop + 2 * ctx.cellmainHeight;
    const columnReach = ctx.scrollLeft + 2 * ctx.cellmainWidth;
    // A layout that comes out the same keeps the arrays, as the canvas draws whole for new ones.
    const { visibledatarow, visibledatacolumn, filterOptions } = ctx;
    ctx.visibledatarow = reaching(sheet.lines('rows'), filtered, rows, ctx.defaultrowlen, rowReach, GRID_ROWS);
    ctx.visibledatacolumn = reaching(sheet.lines('columns'), [], columns, ctx.defaultcollen, columnReach, GRID_COLUMNS);
    if (sameEdges(visibledatarow, ctx.visibledatarow)) ctx.visibledatarow = visibledatarow;
    if (sameEdges(visibledatacolumn, ctx.visibledatacolumn)) ctx.visibledatacolumn = visibledatacolumn;
    // Blank space past the last row and the last column.
    ctx.rh_height = (ctx.visibledatarow.at(-1) ?? 0) + 80;
    ctx.ch_width = (ctx.visibledatacolumn.at(-1) ?? 0) + 120;

    ctx.selections = normalizeSelection(ctx, ctx.selections);
    // A key needs a cursor, so a sheet nobody selected in opens on A1.
    if (!ctx.selections?.length) ctx.selections = normalizeSelection(ctx, [{ row: [0, 0], column: [0, 0] }]);
    createFilterOptions(ctx);
    if (isEqual(filterOptions, ctx.filterOptions)) ctx.filterOptions = filterOptions;
}

function sameEdges(a: readonly number[], b: readonly number[]): boolean {
    return a.length === b.length && a.every((edge, line) => edge === b[line]);
}

// The grid a sheet shows reaches everything it draws or anchors, never less than the default. A line that only holds a
// key, such as a hidden row below the data, shows nothing, nor does a validation, a rule over whole columns.
export function shownGrid(sheet: Sheet): { rows: number; columns: number } {
    const { lastRow, lastColumn } = sheet.extent();
    const { frozenRows = 0, frozenColumns = 0, defaultRowHeight, defaultColWidth } = sheet.fields;
    let rows = Math.max(DEFAULT_SHEET_ROW_COUNT, lastRow + 1, frozenRows);
    let columns = Math.max(DEFAULT_SHEET_COLUMN_COUNT, lastColumn + 1, frozenColumns);
    const reach = (row: number, column: number) => {
        rows = Math.max(rows, row + 1);
        columns = Math.max(columns, column + 1);
    };
    for (const { rect } of sheet.records('merge').values()) reach(rect[2], rect[3]);
    for (const { row, column } of sheet.records('comment').values()) reach(row, column);
    let bottom = 0;
    let right = 0;
    for (const { x, y, width, height } of [...sheet.records('image').values(), ...sheet.records('chart').values()]) {
        bottom = Math.max(bottom, y + height);
        right = Math.max(right, x + width);
    }
    reach(
        lineInRuns(sheet.lines('rows'), defaultRowHeight ?? SHEET_DEFAULT_ROW_HEIGHT, bottom, GRID_ROWS - 1),
        lineInRuns(sheet.lines('columns'), defaultColWidth ?? SHEET_DEFAULT_COL_WIDTH, right, GRID_COLUMNS - 1),
    );
    return { rows, columns };
}

// The line an axis's pixel lies on, each line at its stored size and a hidden one at none, or the axis's last line
// when the pixel lies past them all. A filter's rows count at their size: their room is the scroller's margin.
function lineInRuns(runs: Runs, size: number, pixel: number, last: number) {
    let edge = 0;
    let line = 0;
    // The lines from `line` up to `end`, each `each` pixels: true once the pixel lies on one of them.
    const walk = (end: number, each: number): boolean => {
        if (each > 0 && edge + (end - line) * each > pixel) {
            line += Math.floor((pixel - edge) / each);
            return true;
        }
        edge += (end - line) * each;
        line = end;
        return false;
    };
    for (const [[first, end], attrs] of runs) {
        if (walk(first, size) || walk(end + 1, attrs.hidden ? 0 : (attrs.size ?? size))) return Math.min(line, last);
    }
    return walk(last + 1, size) ? line : last;
}

// The edges of an axis's first `count` lines, and of lines of the default size past them up to `reach` pixels, at most
// `most` lines: a line hidden past them adds nothing, so the view never lays out more than the scroll can show.
function reaching(
    runs: Runs,
    out: readonly Span[],
    count: number,
    size: number,
    reach: number,
    most: number,
): number[] {
    const laid = edges(runs, out, Math.min(count, most), size);
    const gap = reach - (laid.at(-1) ?? 0);
    return gap <= 0 || count >= most ? laid : edges(runs, out, Math.min(count + Math.ceil(gap / size), most), size);
}

// The far edge of each of an axis's first `count` lines, in pixels: its size with the gridline on its last pixel, as
// Excel counts it and the export draws it. A line that is hidden or `out` adds nothing.
function edges(runs: Runs, out: readonly Span[], count: number, size: number): number[] {
    const sizes = new Array<number>(count).fill(size);
    for (const [[first, last], attrs] of runs) {
        sizes.fill(attrs.hidden ? 0 : (attrs.size ?? size), first, Math.min(last, count - 1) + 1);
    }
    for (const [first, last] of out) sizes.fill(0, first, Math.min(last, count - 1) + 1);
    let edge = 0;
    for (let line = 0; line < count; line += 1) {
        edge += sizes[line];
        sizes[line] = edge;
    }
    return sizes;
}
