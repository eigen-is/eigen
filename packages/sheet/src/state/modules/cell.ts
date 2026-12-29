// Single cells and ranges in the open sheet: a cell's value as text, the merge around it, a range grown over its
// merges, a cell's CSS for the editor box and a copy as HTML, and range text such as referenceRange and selectionName.
// The mouse and keyboard handlers, the overlay and the clipboard read them.

import { GRID_COLUMNS, quoteSheetName } from '@workspace/formula/text';
import { getFontFamily } from '@workspace/lib/constants/fonts';
import { cellFontName, columnIndexToLabel, SHEET_DEFAULT_FONT_SIZE } from '@workspace/lib/sheets';
import type { CellAttrs, Rect, SheetRef } from '@workspace/lib/sheets/ops';
import { sameRect } from '@workspace/lib/sheets/rect';
import type { Book, Sheet } from '../../engine/book/handle';
import type { ComputeMap } from '../../engine/conditional-format';
import { withRuleLook } from '../../engine/conditional-format';
import { verticalAlign } from '../../engine/format';
import { LAST_COLUMN, LAST_ROW } from '../../engine/formula-utils';
import type { FormulaDependency } from '../../engine/types';
import type { Context, GridView, RuleView } from '../context';
import type { RangeOrWholeAxis, SingleRange } from '../types';
import { shownGrid } from '../view';
import { checkCF, conditionalStyles } from './condition-format';
import { DEFAULT_TEXT_COLOR, hexColor, runStyleOf } from './inline-string';
import { typedRef } from './rule-ranges';
import { VERTICAL_ALIGNS } from './toolbar';

// A cell's value as text, an error as its own text and an empty cell as empty.
export function scalarText(sheet: Sheet, r: number, c: number): string {
    return String(sheet.scalar(r, c) ?? '');
}

// The merge over a cell of the current sheet: the pixels it spans down and across, then its first and last line. Its
// top bound sits a pixel above its first row.
export function mergeBorder(ctx: GridView, row: number, column: number) {
    const merge = ctx.book.sheet(ctx.currentSheetId)?.merge(row, column);
    if (!merge) return null;
    const [top, left, bottom, right] = merge;
    return {
        row: [top === 0 ? -1 : ctx.visibledatarow[top - 1] - 1, ctx.visibledatarow[bottom], top, bottom],
        column: [left === 0 ? 0 : ctx.visibledatacolumn[left - 1], ctx.visibledatacolumn[right], left, right],
    };
}

// The merge a cell lies in, which holds its text in its first cell, or the cell alone.
export function mergeOrCell(sheet: Sheet | undefined, row: number, column: number): Rect {
    return sheet?.merge(row, column) ?? [row, column, row, column];
}

// Whether a merge covers the cell, so its first cell holds the text and this one shows none.
export function isCovered(sheet: Sheet, row: number, column: number): boolean {
    const [top, left] = mergeOrCell(sheet, row, column);
    return top !== row || left !== column;
}

export function rectOf({ row, column }: SingleRange): Rect {
    return [row[0], column[0], row[1], column[1]];
}

// A range grown over every merge it meets, and over the merges those reach in turn.
export function grownOverMerges(ctx: GridView, range: SingleRange): SingleRange {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return range;
    let grown = rectOf(range);
    let held: Rect;
    do {
        held = grown;
        for (const [top, left, bottom, right] of sheet.mergesIn(held)) {
            grown = [
                Math.min(grown[0], top),
                Math.min(grown[1], left),
                Math.max(grown[2], bottom),
                Math.max(grown[3], right),
            ];
        }
    } while (!sameRect(held, grown));
    return { row: [grown[0], grown[2]], column: [grown[1], grown[3]] };
}

function isWholeColumnRef(range: RangeOrWholeAxis): range is { row: [null, null]; column: number[] } {
    return range.row[0] === null && range.column[0] !== null;
}
function isWholeRowRef(range: RangeOrWholeAxis): range is { row: number[]; column: [null, null] } {
    return range.row[0] !== null && range.column[0] === null;
}

// A range as text like A1:A2. Null rows make a whole-column ref (`A:A`), null columns a whole-row ref (`1:1`).
export function rangeLabel(ctx: Pick<Context, 'book' | 'currentSheetId'>, sheetId: string, range: RangeOrWholeAxis) {
    let prefix = '';
    if (sheetId !== ctx.currentSheetId) {
        const sheet = ctx.book.sheet(sheetId);
        if (!sheet) return '';
        prefix = `${quoteSheetName(sheet.fields.name)}!`;
    }

    if (isWholeColumnRef(range)) {
        return `${prefix}${columnIndexToLabel(range.column[0])}:${columnIndexToLabel(range.column[1])}`;
    }
    if (isWholeRowRef(range)) {
        return `${prefix}${range.row[0] + 1}:${range.row[1] + 1}`;
    }

    const { row, column } = range;
    const first = `${prefix}${columnIndexToLabel(column[0])}${row[0] + 1}`;
    if (column[0] === column[1] && row[0] === row[1]) return first;
    return `${first}:${columnIndexToLabel(column[1])}${row[1] + 1}`;
}

// The range that names the given one: the first cell of a range that is one whole merge, as one cell is named, and any
// other range itself.
export function namedRange(ctx: Pick<Context, 'book' | 'currentSheetId'>, range: SingleRange): SingleRange {
    const [row, column] = [range.row[0], range.column[0]];
    const merge = ctx.book.sheet(ctx.currentSheetId)?.merge(row, column);
    return merge && sameRect(merge, rectOf(range)) ? { row: [row, row], column: [column, column] } : range;
}

// The last selection's name, which the screen reader's line gives too: a whole column B:B, a whole row 2:2 and a whole
// sheet A:XFD, as the end laid out moves with the scroll.
export function selectionName(context: Pick<Context, 'book' | 'currentSheetId' | 'selections'>): string {
    const last = context.selections?.at(-1);
    if (!(last && last.row_focus != null && last.column_focus != null)) return '';
    const { row, column, row_select, column_select } = last;
    const name = (range: RangeOrWholeAxis) => rangeLabel(context, context.currentSheetId, range);
    if (column_select) return name({ row: [null, null], column: row_select ? [0, GRID_COLUMNS - 1] : column });
    if (row_select) return name({ row, column: [null, null] });
    return name(namedRange(context, last));
}

// The cells a typed reference covers, such as a highlighted range in the formula bar.
export function referenceRange(ctx: Pick<Context, 'book' | 'currentSheetId'>, text: string): FormulaDependency | null {
    const ref = typedRef(ctx.book, text, ctx.currentSheetId);
    return ref ? shownRange(ctx.book, ref) : null;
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

// A cell's CSS on the current sheet: its conditional format, the caller's or computed here, over its look. A cell that
// holds nothing and wears the plain look has none.
export function getStyleByCell(ctx: RuleView, r: number, c: number, cfCompute?: ComputeMap) {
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
