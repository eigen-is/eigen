// What the grid's view owes to the book: which sheet is on screen, and that sheet's geometry, laid out from the lines
// the book holds. settleView runs once for every version of the book, whoever made it, with what that version changed:
// a load changes everything, a recalc pass names the cells whose value it changed, and an edit will name its own. The
// rule counts, rule answers and chart drawings kept from version to version are dropped where the version changed what
// they read.

import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import { SHEET_DEFAULT_COL_WIDTH, SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import type { LineAttrs, Rect, Span } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../engine/book/handle';
import { DEFAULT_SHEET_COLUMN_COUNT, DEFAULT_SHEET_ROW_COUNT } from '../engine/defaults';
import type { Context } from './context';
import { cancelNormalSelected } from './modules/cell';
import { forgetChartDrawings } from './modules/chart';
import { forgetRules } from './modules/condition-format';
import { createFilterOptions } from './modules/filter';
import { normalizeSelection } from './modules/selection';

// The cells a version changed, as rectangles by sheet id: their content, their look or their value. A version that
// may have moved cells, as a line insert, a sort, a filter or a change of the sheet list does, says 'all': what a
// reader keeps by row and column, such as a formula rule's answers, is then another cell's.
export type Changed = 'all' | readonly (readonly [sheet: string, rect: Rect])[];

export function settleView(ctx: Context, changed: Changed): void {
    forgetRules(ctx.book, changed);
    forgetChartDrawings(ctx.book, changed);
    if (changed !== 'all') return;
    settleCurrentSheet(ctx);
    layOut(ctx);
}

// A load, a delete or a hide can take away the sheet on screen.
export function settleCurrentSheet(ctx: Context): void {
    if (isShown(ctx.book.sheet(ctx.currentSheetId))) return;
    const next = firstVisibleSheetId(ctx);
    if (next !== undefined) changeSheet(ctx, next);
}

export function firstVisibleSheetId(ctx: Context, excludeId?: string): string | undefined {
    return ctx.book.sheets().find((sheet) => isShown(sheet) && sheet.id !== excludeId)?.id;
}

function isShown(sheet: Sheet | undefined): boolean {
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
            selectionActive: ctx.selectionActive,
            selections: ctx.selections,
        },
    };
    cancelNormalSelected(ctx);
    ctx.validationListOpen = false;
    ctx.activeObject = undefined;
    ctx.currentSheetId = id;
    const record = ctx.sheetViewRecord[id];
    ctx.scrollRequest = { left: record?.scrollLeft ?? 0, top: record?.scrollTop ?? 0 };
    ctx.selectionActive = record?.selectionActive ?? false;
    ctx.selections = record?.selections;
    ctx.formulaRangeSelections = [];
    layOut(ctx);
}

// The current sheet's geometry, gridlines, selection boxes and filter boxes. A sheet nobody selected in opens on A1: a
// key needs a cursor.
function layOut(ctx: Context): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;
    const { defaultRowHeight, defaultColWidth, grid } = sheet.fields;
    ctx.defaultrowlen = defaultRowHeight ?? SHEET_DEFAULT_ROW_HEIGHT;
    ctx.defaultcollen = defaultColWidth ?? SHEET_DEFAULT_COL_WIDTH;
    ctx.showGridLines = grid !== 0;

    const { rows, columns } = shownGrid(sheet);
    const filtered = [...sheet.records('filterColumn').values()].flatMap((column) => column.rows);
    ctx.visibledatarow = edges(sheet.lines('rows'), filtered, rows, ctx.defaultrowlen);
    ctx.visibledatacolumn = edges(sheet.lines('columns'), [], columns, ctx.defaultcollen);
    // Blank space past the last row and the last column.
    ctx.rh_height = ctx.visibledatarow[rows - 1] + 80;
    ctx.ch_width = ctx.visibledatacolumn[columns - 1] + 120;

    normalizeSelection(ctx, ctx.selections);
    if (!ctx.selections?.length) ctx.selections = normalizeSelection(ctx, [{ row: [0, 0], column: [0, 0] }]);
    createFilterOptions(ctx);
}

// The grid a sheet shows reaches everything the sheet draws or anchors: its used part, merges, frozen panes, comments,
// the validations that draw a tick box or a chevron, and the far edge of its images and charts, never less than the
// default grid. A line that only holds a key shows nothing: a file that hides every row below its data keeps its
// million rows off the screen.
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
    for (const { rule, ranges } of sheet.records('validation').values()) {
        if (rule.type === 'checkbox' || rule.type === 'dropdown') for (const rect of ranges) reach(rect[2], rect[3]);
    }
    let bottom = 0;
    let right = 0;
    for (const { x, y, width, height } of [...sheet.records('image').values(), ...sheet.records('chart').values()]) {
        bottom = Math.max(bottom, y + height);
        right = Math.max(right, x + width);
    }
    reach(
        lineAt(sheet.lines('rows'), defaultRowHeight ?? SHEET_DEFAULT_ROW_HEIGHT, bottom, GRID_ROWS - 1),
        lineAt(sheet.lines('columns'), defaultColWidth ?? SHEET_DEFAULT_COL_WIDTH, right, GRID_COLUMNS - 1),
    );
    return { rows, columns };
}

// The line an axis's pixel lies on, each line at its stored size and a hidden one at none, or the axis's last line
// when the pixel lies past them all. A filter's rows count at their size: their room is the scroller's margin.
function lineAt(runs: readonly (readonly [Span, Readonly<LineAttrs>])[], size: number, pixel: number, last: number) {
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

// The far edge of each of an axis's first `count` lines, in pixels from the sheet's corner. A line is its stored size
// with the gridline drawn on its last pixel, as Excel counts it and the export draws it; a line that is hidden or
// `out` adds nothing.
function edges(
    runs: readonly (readonly [Span, Readonly<LineAttrs>])[],
    out: readonly Span[],
    count: number,
    size: number,
): number[] {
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
