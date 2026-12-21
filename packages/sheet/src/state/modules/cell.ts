// Single cells and ranges in the open sheet: a cell's value as text, the merge around it, a range grown over its
// merges, a cell's CSS for the editor box and a copy as HTML, and range text such as referenceRange and selectionName.
// cancelNormalSelected ends the open edit.

import { findSheetByName, quoteSheetName } from '@workspace/formula/text';
import { getFontFamily } from '@workspace/lib/constants/fonts';
import { cellFontName, columnIndexToLabel, SHEET_DEFAULT_FONT_SIZE } from '@workspace/lib/sheets';
import type { CellAttrs, Rect, SheetRef } from '@workspace/lib/sheets/ops';
import type { Book, Sheet } from '../../engine/book/handle';
import { sheetNames } from '../../engine/book/handle';
import type { ComputeMap } from '../../engine/conditional-format';
import { withRuleLook } from '../../engine/conditional-format';
import { verticalAlign } from '../../engine/format';
import { LAST_COLUMN, LAST_ROW, resolveCellRange } from '../../engine/formula-utils';
import type { FormulaDependency } from '../../engine/types';
import type { Context } from '../context';
import type { RangeOrWholeAxis } from '../types';
import { shownGrid } from '../view';
import { checkCF, conditionalStyles } from './condition-format';
import { DEFAULT_TEXT_COLOR, hexColor, runStyleOf } from './inline-string';
import { VERTICAL_ALIGNS } from './toolbar';

// A cell's value as text, an error as its own text and an empty cell as empty.
export function scalarText(sheet: Sheet, r: number, c: number): string {
    return String(sheet.scalar(r, c) ?? '');
}

// The merge over a cell of the current sheet: the pixels it spans down and across, then its first and last line. Its
// top bound sits a pixel above its first row.
export function mergeBorder(
    ctx: Pick<Context, 'book' | 'currentSheetId' | 'visibledatarow' | 'visibledatacolumn'>,
    row: number,
    column: number,
) {
    const merge = ctx.book.sheet(ctx.currentSheetId)?.merge(row, column);
    if (!merge) return null;
    const [top, left, bottom, right] = merge;
    return {
        row: [top === 0 ? -1 : ctx.visibledatarow[top - 1] - 1, ctx.visibledatarow[bottom], top, bottom],
        column: [left === 0 ? 0 : ctx.visibledatacolumn[left - 1], ctx.visibledatacolumn[right], left, right],
    };
}

// Grows the selection over one merge it meets, on the axes where the selection's edge falls inside the merge.
function mergeMove(
    ctx: Context,
    [rowStart, columnStart, rowEnd, columnEnd]: Rect,
    columnSelected: number[],
    rowSelected: number[],
    top: number,
    height: number,
    left: number,
    width: number,
): [number[], number[], number, number, number, number] | null {
    const border = mergeBorder(ctx, rowStart, columnStart);
    if (!border) return null;
    const [rowTop, rowBottom] = border.row;
    const [columnLeft, columnRight] = border.column;

    if (rowSelected[0] <= rowEnd && rowSelected[0] >= rowStart) {
        height += top - rowTop;
        top = rowTop;
        rowSelected[0] = rowStart;
    }
    if (rowSelected[1] >= rowStart && rowSelected[1] <= rowEnd) {
        height = rowBottom - top;
        rowSelected[1] = rowEnd;
    }
    if (columnSelected[0] <= columnEnd && columnSelected[0] >= columnStart) {
        width += left - columnLeft;
        left = columnLeft;
        columnSelected[0] = columnStart;
    }
    if (columnSelected[1] >= columnStart && columnSelected[1] <= columnEnd) {
        width = columnRight - left;
        columnSelected[1] = columnEnd;
    }
    return [columnSelected, rowSelected, top, height, left, width];
}

// Grows a selection over every merge it meets, and over the merges those reach in turn.
export function mergeMoveMain(
    ctx: Context,
    columns: readonly number[],
    rows: readonly number[],
    top: number,
    height: number,
    left: number,
    width: number,
): [number[], number[], number, number, number, number] | null {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return null;

    // The lines given are a selection's own, which the version before still reads: the grown ones are new lists.
    let rowSelected = [rows[0], Math.max(rows[0], rows[1])];
    let columnSelected = [columns[0], Math.max(columns[0], columns[1])];

    // The book hands out the rects it holds, so a merge is the same object on every pass.
    const moved = new Set<Rect>();
    let grew = true;
    while (grew) {
        grew = false;
        const rect: Rect = [rowSelected[0], columnSelected[0], rowSelected[1], columnSelected[1]];
        for (const merge of sheet.mergesIn(rect)) {
            if (moved.has(merge)) continue;
            const grown = mergeMove(ctx, merge, columnSelected, rowSelected, top, height, left, width);
            if (grown != null) {
                moved.add(merge);
                [columnSelected, rowSelected, top, height, left, width] = grown;
                grew = true;
            }
        }
    }

    return [columnSelected, rowSelected, top, height, left, width];
}

export function endRangeSelect(ctx: Context) {
    if (ctx.picker.selectingRangeIndex === -1) {
        ctx.formulaRangeSelect = undefined;
    }
}

// Ends the open edit, committed or not, and closes the formula popups.
export function cancelNormalSelected(ctx: Context) {
    endRangeSelect(ctx);

    ctx.editingCellPosition = [];
    ctx.formulaRangeHighlight = [];
    ctx.functionHint = null;
    ctx.functionCandidates = [];

    ctx.picker.started = false;
    ctx.picker.dragColumn = false;
    ctx.picker.dragRow = false;
}

function isWholeColumnRef(range: RangeOrWholeAxis): range is { row: [null, null]; column: number[] } {
    return range.row[0] === null && range.column[0] !== null;
}
function isWholeRowRef(range: RangeOrWholeAxis): range is { row: number[]; column: [null, null] } {
    return range.row[0] !== null && range.column[0] === null;
}

// A range as text like A1:A2. Null rows make a whole-column ref (`A:A`), null columns a whole-row ref (`1:1`).
export function rangeLabel(
    ctx: Pick<Context, 'book' | 'currentSheetId'>,
    sheetId: string,
    range: RangeOrWholeAxis,
    currentId: string = ctx.currentSheetId,
) {
    let prefix = '';
    if (sheetId !== currentId) {
        const sheet = ctx.book.sheet(sheetId);
        if (!sheet) return '';
        prefix = `${quoteSheetName(sheet.fields.name)}!`;
    }

    if (isWholeColumnRef(range)) {
        return `${prefix + columnIndexToLabel(range.column[0])}:${columnIndexToLabel(range.column[1])}`;
    }
    if (isWholeRowRef(range)) {
        return `${prefix + (range.row[0] + 1)}:${range.row[1] + 1}`;
    }

    const { row, column } = range;
    if (column[0] === column[1] && row[0] === row[1]) {
        return prefix + columnIndexToLabel(column[0]) + (row[0] + 1);
    }
    return `${prefix + columnIndexToLabel(column[0]) + (row[0] + 1)}:${columnIndexToLabel(column[1])}${row[1] + 1}`;
}

// The last selection's name: a selection that is one merge is named by its first cell, as one cell is, a wider one by
// its range. The screen reader's line names it so too.
export function selectionName(context: Pick<Context, 'book' | 'currentSheetId' | 'selections'>): string {
    const last = context.selections?.at(-1);
    if (!(last && last.row_focus != null && last.column_focus != null)) return '';
    const { row, column } = last;
    const merge = context.book.sheet(context.currentSheetId)?.merge(last.row_focus, last.column_focus);
    const oneMerge = merge?.join() === [row[0], column[0], row[1], column[1]].join();
    const named = merge && oneMerge ? { row: [merge[0], merge[0]], column: [merge[1], merge[1]] } : last;
    return rangeLabel(context, context.currentSheetId, named);
}

// The cells a typed reference covers, such as a highlighted range in the formula bar, as shownRange gives them.
export function referenceRange(ctx: Pick<Context, 'book' | 'currentSheetId'>, text: string): FormulaDependency | null {
    const named = sheetNames(ctx.book);
    const range = resolveCellRange((name) => findSheetByName(named, name), text, ctx.currentSheetId);
    if (!range) return null;
    const { row, column, sheetId } = range;
    return shownRange(ctx.book, { sheet: sheetId, rect: [row[0], column[0], row[1], column[1]] });
}

// The cells a ref covers, such as a link's or a list's source: a whole column or row stops at the end of the grid its
// sheet shows. null when its sheet is gone or the cells lie past that end.
export function shownRange(book: Book, { sheet: sheetId, rect }: SheetRef): FormulaDependency | null {
    const sheet = book.sheet(sheetId);
    if (!sheet) return null;
    const [top, left, bottom, right] = rect;
    const { rows, columns } = shownGrid(sheet);
    const lastRow = bottom >= LAST_ROW ? rows - 1 : bottom;
    const lastColumn = right >= LAST_COLUMN ? columns - 1 : right;
    if (lastRow < top || lastColumn < left) return null;
    return { row: [top, lastRow], column: [left, lastColumn], sheetId };
}

// The look of the cell the editor has open, which the editor types and loads fonts in; undefined while none is open.
export function editedCellLook(
    ctx: Pick<Context, 'book' | 'currentSheetId' | 'editingCellPosition'>,
): Readonly<CellAttrs> | undefined {
    const [r, c] = ctx.editingCellPosition;
    return ctx.editingCellPosition.length > 0 ? ctx.book.sheet(ctx.currentSheetId)?.look(r, c) : undefined;
}

// A cell's CSS on the current sheet: its conditional format over its look, which conditionalStyles computes unless the
// caller did, so it reads what that reads. A cell that holds nothing and wears the plain look has none.
export function getStyleByCell(
    ctx: Pick<Context, 'book' | 'currentSheetId'> & Parameters<typeof conditionalStyles>[0],
    r: number,
    c: number,
    cfCompute?: ComputeMap | null,
) {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const own = sheet?.look(r, c) ?? {};
    if (!sheet || (sheet.content(r, c) === null && Object.keys(own).length === 0)) return {};
    const look = withRuleLook(own, checkCF(r, c, cfCompute ?? conditionalStyles(ctx, [[r, c, r, c]])));

    const style: Record<string, string> = {};
    const background = hexColor(look.bg);
    if (background) style.background = background;
    if (look.ht === 0) style.textAlign = 'center';
    else if (look.ht === 2) style.textAlign = 'right';
    // A copied td names only an alignment the cell stores, so the program it lands in reads no default as its own.
    if (look.vt !== undefined) style.verticalAlign = VERTICAL_ALIGNS[verticalAlign(look)];
    // A rich cell's box shows its own style too: its spans state only where a run differs from it. The look is read as
    // runs are, so the box and the runs typed in it agree.
    const { bl, it, cl, fs, fc } = runStyleOf(look);
    if (bl) style.fontWeight = 'bold';
    if (it) style.fontStyle = 'italic';
    const font = cellFontName(look.ff);
    if (font) style.fontFamily = getFontFamily(font);
    if (fs !== SHEET_DEFAULT_FONT_SIZE) style.fontSize = `${fs}pt`;
    if (fc !== DEFAULT_TEXT_COLOR) style.color = fc;
    if (cl) style.textDecoration = 'line-through';
    if (look.un === 1) style.borderBottom = `${Math.floor(fs / 9)}px solid ${fc}`;
    return style;
}
