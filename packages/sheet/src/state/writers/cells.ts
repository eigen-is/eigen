// The writers of what cells hold, each one batch: Delete and Clear empty the selection, a tick box toggles, a block
// of cells moves, as a drag or a cut does, Autosum sums the numbers beside a selection, Split text writes a column's
// pieces across its rows, and Replace rewrites the matching cells of every sheet. A text they write is read as typed,
// a formula included. Over a range they skip the rows the filter leaves out and write the rows hidden by hand.

import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import { applyPreserveCase, buildSearchRegex } from '@workspace/lib/doc-search';
import { escapeHtml } from '@workspace/lib/html';
import type { CellContent, FormatOp, InputContent, InputOp, Op, Placed, Rect } from '@workspace/lib/sheets/ops';
import { textIndex } from '@workspace/lib/sheets/ops';
import { within } from '@workspace/lib/sheets/rect';
import type { DocSearchOptions } from '@workspace/lib/types/doc-search';
import { filteredRows, runsOutside } from '../../engine/book/block-ops';
import type { Book, Sheet } from '../../engine/book/handle';
import type { Context } from '../context';
import { getRangetxt, scalarText } from '../modules/cell';
import { openCellEditor } from '../modules/cell-editor';
import { rangeColor } from '../modules/color';
import { getCellDataValidation, holdsTickBox, isCheckboxChecked } from '../modules/data-validation';
import { functionCallHtml } from '../modules/formula-editor';
import { createRangeHighlight } from '../modules/formula-range';
import { matchText } from '../modules/search-replace';
import type { Apply } from '../session';
import type { SearchHighlight } from '../types';
import { typeCell, typedContent } from './typing';

const PART_MERGE = 'This edit would cut merged cells in two.';
const PAST_GRID = 'This edit would push cells past the last row or column.';
const FILTERED_MOVE = 'Cells in rows a filter hides cannot be moved. Clear the filter first.';

// Whether the rectangle holds part of a merge, which an edit over it would cut in two.
export function cutsMerge(sheet: Sheet, rect: Rect): boolean {
    return sheet.mergesIn(rect).some((merge) => !within(merge, rect));
}

// A target past the grid's end, or one that cuts a merge in two, is refused with a notice.
export function refused(ctx: Context, sheet: Sheet, target: Rect): boolean {
    if (target[2] >= GRID_ROWS || target[3] >= GRID_COLUMNS) ctx.warning = PAST_GRID;
    else if (cutsMerge(sheet, target)) ctx.warning = PART_MERGE;
    else return false;
    return true;
}

// Delete and Clear contents take what each selected cell holds and leave its format, as in Excel and Google Sheets.
// A link goes with the blue underline it put on. A selection that holds nothing writes nothing.
export function clearCells(ctx: Context, apply: Apply): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    const rects = (ctx.selections ?? []).map(({ row, column }): Rect => [row[0], column[0], row[1], column[1]]);
    if (rects.some((rect) => cutsMerge(sheet, rect))) {
        ctx.warning = PART_MERGE;
        return;
    }
    const filtered = filteredRows(sheet);
    const ops: Op[] = [];
    for (const [top, left, bottom, right] of rects) {
        const held = runsOutside(top, bottom, filtered)
            .map(([first, last]): Rect => [first, left, last, right])
            .filter((rect) => !sheet.values(rect).next().done || sheet.links(rect).length > 0);
        if (held.length === 0) continue;
        const links = held.flatMap((rect) => sheet.links(rect));
        if (links.length > 0) {
            const ranges = links.map(({ row, column }): Rect => [row, column, row, column]);
            ops.push({ kind: 'format', sheet: sheet.id, ranges, clear: ['fc', 'un'] });
        }
        ops.push({ kind: 'input', sheet: sheet.id, runs: held.map((rect) => [rect, null]) });
    }
    apply(ops);
}

// A click on a tick box, or Space or Enter on the focused one, writes the rule's other value. False for a cell that
// holds no box to tick, so the click or the key goes on as usual.
export function toggleTickBox(ctx: Context, apply: Apply, row: number, column: number): boolean {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const rule = getCellDataValidation(ctx, row, column);
    if (!sheet || rule?.type !== 'checkbox' || !holdsTickBox(ctx, row, column)) return false;
    typeCell(ctx, apply, row, column, isCheckboxChecked(rule, sheet.scalar(row, column)) ? rule.value2 : rule.value1);
    return true;
}

// Moves the block `from` of the sheet `id` to the current sheet at `toRow` and `toColumn`, as one move that takes the
// cells with all they hold and wear, and the formulas that read them along. A block a merge or the filter cuts, on
// either side, is refused before it is written. True when the Session took the move.
export function moveCells(ctx: Context, apply: Apply, id: string, from: Rect, toRow: number, toColumn: number) {
    const source = ctx.book.sheet(id);
    const landing = ctx.book.sheet(ctx.currentSheetId);
    if (!source || !landing) return false;
    const [top, left, bottom, right] = from;
    const to: Rect = [toRow, toColumn, toRow + bottom - top, toColumn + right - left];
    if (refused(ctx, source, from) || refused(ctx, landing, to)) return false;
    const meets = (sheet: Sheet, [first, , last]: Rect) =>
        filteredRows(sheet).some(([start, end]) => start <= last && end >= first);
    if (meets(source, from) || meets(landing, to)) {
        ctx.warning = FILTERED_MOVE;
        return false;
    }
    return apply([{ kind: 'move', sheet: id, from, toSheet: landing.id, toRow, toColumn }]);
}

// The cells a writer types, each text read as a person typing it into its cell would have it read: one input, and a
// format for each number format a typed number brings. A text past its bound refuses them all, with the reason.
export function typedCells(book: Book, sheet: Sheet, typed: readonly Placed<string>[]): Op[] | string {
    const texts = new Map<string, number>();
    const cells: Placed<InputContent | null>[] = [];
    const brought = new Map<string, Rect[]>();
    for (const [row, column, text] of typed) {
        const read = typedContent(book, sheet, row, column, text);
        if (typeof read === 'string') return read;
        const { content, fa } = read;
        if (fa) {
            const ranges = brought.get(fa) ?? [];
            brought.set(fa, ranges);
            ranges.push([row, column, row, column]);
        }
        cells.push([row, column, content && indexed(texts, content)]);
    }
    const input: InputOp = { kind: 'input', sheet: sheet.id, cells: cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]) };
    if (texts.size > 0) input.texts = [...texts.keys()];
    const formats = [...brought].map(
        ([fa, ranges]): FormatOp => ({ kind: 'format', sheet: sheet.id, ranges, set: { fa } }),
    );
    return [...formats, input];
}

// A content as an input op lists it: its formula by the index of its text.
export function indexed(texts: Map<string, number>, { f, ...rest }: CellContent): InputContent {
    return f === undefined ? rest : { ...rest, f: textIndex(texts, f) };
}

// Split text: the first selected column's texts cut at the pattern, each row's pieces written across from its own
// cell, as many columns as the widest cell has pieces, the rest of a shorter row emptied. A row whose cell is empty is
// left as it is, as Excel leaves it.
export function splitText(ctx: Context, apply: Apply, pattern: string, width: number): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const selection = ctx.selections?.[0];
    if (!sheet || !selection || !ctx.allowEdit) return;
    const [top, bottom] = selection.row;
    const column = selection.column[0];
    if (refused(ctx, sheet, [top, column, bottom, column + width - 1])) return;
    const reg = pattern === '' ? null : new RegExp(pattern, 'g');
    const typed: Placed<string>[] = [];
    for (const [first, last] of runsOutside(top, bottom, filteredRows(sheet))) {
        for (const { r } of sheet.values([first, column, last, column])) {
            const text = sheet.display(r, column) || scalarText(sheet, r, column);
            const pieces = reg ? text.split(reg) : [text];
            for (let at = 0; at < width; at += 1) typed.push([r, column + at, pieces[at] ?? '']);
        }
    }
    const ops = typedCells(ctx.book, sheet, typed);
    if (typeof ops === 'string') ctx.warning = ops;
    else apply(ops);
}

// Replace rewrites every occurrence of the query in each of `cells` that still matches it, on any sheet, as one batch,
// and answers how many cells it rewrote. A formula is left alone, as in Excel and Google Sheets.
export function replaceCells(
    ctx: Context,
    apply: Apply,
    cells: readonly SearchHighlight[],
    query: string,
    replacement: string,
    opts: DocSearchOptions,
    preserveCase: boolean,
): number {
    const regex = buildSearchRegex(query, opts);
    if (regex == null || !ctx.allowEdit) return 0;
    const bySheet = new Map<string, Placed<string>[]>();
    for (const { sheetId, r, c } of cells) {
        const sheet = ctx.book.sheet(sheetId);
        if (!sheet || sheet.hasFormula(r, c)) continue;
        const text = matchText(sheet, r, c);
        regex.lastIndex = 0;
        // A function replacement takes the text as it is, so a $1 stays a $1.
        const replaced = text.replace(regex, (match) =>
            preserveCase ? applyPreserveCase(match, replacement) : replacement,
        );
        if (replaced === text) continue;
        const typed = bySheet.get(sheetId) ?? [];
        bySheet.set(sheetId, typed);
        typed.push([r, c, replaced]);
    }
    const ops: Op[] = [];
    for (const [id, typed] of bySheet) {
        const sheet = ctx.book.sheet(id);
        const written = sheet && typedCells(ctx.book, sheet, typed);
        if (typeof written === 'string') {
            ctx.warning = written;
            return 0;
        }
        ops.push(...(written ?? []));
    }
    if (!apply(ops)) return 0;
    return [...bySheet.values()].reduce((count, typed) => count + typed.length, 0);
}

// The walk back over blanks for numbers to sum gives up past this many blank cells.
const MOST_BLANKS = 40;

const CLOSE_HTML = '<span dir="auto" class="sheet-formula-text-color">)</span>';

// Autosum, from the Insert menu: on one cell it opens the editor on a sum of the numbers it finds above or to the left,
// to confirm with Enter or to change, and on a range it writes each sum straight past the range, in one batch. With
// nothing to sum it opens an empty call.
export function autosum(ctx: Context, apply: Apply, name: string): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    const call = name.toUpperCase();
    const sums = new Map<string, Placed<string>>();
    const number = (r: number, c: number) => typeof sheet.value(r, c) === 'number' && sheet.date(r, c) === null;
    // A cell a sum must not write over, a sum this autosum writes included.
    const held = (r: number, c: number) => sums.has(`${r}_${c}`) || String(sheet.value(r, c) ?? '') !== '';
    // Where the run of numbers before `end` starts along the row or down the column `line`, walking back over blanks
    // and stopping at a text.
    const numbersStart = (line: number, end: number, across: boolean) => {
        let start: number | undefined;
        let blanks = 0;
        for (let at = end - 1; at >= 0 && blanks <= MOST_BLANKS; at -= 1) {
            const [r, c] = across ? [line, at] : [at, line];
            if (number(r, c)) start = at;
            else if (held(r, c)) break;
            else blanks += 1;
        }
        return start;
    };
    const write = (r: number, c: number, range: Rect) => {
        const [top, left, bottom, right] = range;
        const reference = getRangetxt(ctx, sheet.id, { row: [top, bottom], column: [left, right] });
        sums.set(`${r}_${c}`, [r, c, `=${call}(${reference})`]);
    };
    const open = (r: number, c: number, range?: Rect) => {
        if (!range) {
            openCellEditor(ctx, r, c, { html: `${functionCallHtml(call)}${CLOSE_HTML}`, caret: call.length + 2 });
            return;
        }
        const [top, left, bottom, right] = range;
        const reference = getRangetxt(ctx, sheet.id, { row: [top, bottom], column: [left, right] });
        const html = `${functionCallHtml(call)}<span class="sheet-formula-functionrange-cell" rangeindex="0" dir="auto" style="color:${rangeColor(0)};">${escapeHtml(reference)}</span>${CLOSE_HTML}`;
        openCellEditor(ctx, r, c, { html, caret: call.length + 2 + reference.length });
        createRangeHighlight(ctx, html);
        // A press on the grid then replaces the range, as a pick does.
        ctx.picker.rangestart = true;
        ctx.picker.rangechangeindex = 0;
    };
    // One line of cells, `fix` a column when `down`, summed over [first, last]: a blank line sums what lies before
    // each of its cells, a line of numbers sums itself into the first free cell past it.
    const sumLine = (down: boolean, fix: number, [first, last]: number[], focus: number, blanksSum: boolean) => {
        const cell = (at: number): [number, number] => (down ? [at, fix] : [fix, at]);
        const numbers = Array.from({ length: last - first + 1 }, (_, at) => number(...cell(first + at)));
        const blank = numbers.every((isNumber, at) => !isNumber && !held(...cell(first + at)));
        if (blank && blanksSum) {
            if (numbersStart(focus, fix, down) === undefined) {
                open(...(down ? ([focus, fix] as const) : ([fix, focus] as const)));
                return;
            }
            for (let step = 0; step <= last - first; step += 1) {
                const at = focus === first ? first + step : last - step;
                const start = numbersStart(at, fix, down);
                if (start === undefined) break;
                const [r, c] = cell(at);
                write(r, c, down ? [r, start, r, fix - 1] : [start, c, fix - 1, c]);
            }
            return;
        }
        if (!numbers.includes(true)) return;
        // The sum lands on the first free cell past the line, or it would read itself.
        const end = down ? GRID_ROWS : GRID_COLUMNS;
        let at = last + 1;
        while (at < end && held(...cell(at))) at += 1;
        if (at < end) write(...cell(at), down ? [first, fix, last, fix] : [fix, first, fix, last]);
    };
    for (const { row, column, row_focus, column_focus } of ctx.selections ?? []) {
        const [top, bottom] = row;
        const [left, right] = column;
        if (top !== bottom && left !== right) {
            for (let r = top; r <= bottom; r += 1) sumLine(false, r, column, column_focus ?? left, false);
            for (let c = left; c <= right; c += 1) sumLine(true, c, row, row_focus ?? top, false);
        } else if (top !== bottom) sumLine(true, left, row, row_focus ?? top, true);
        else if (left !== right) sumLine(false, top, column, column_focus ?? left, true);
        else {
            // One cell sums the numbers above it, unless only the cell to its left holds a number.
            const above = numbersStart(left, top, false);
            const before = numbersStart(top, left, true);
            const leftNumber = left > 0 && number(top, left - 1);
            if (above !== undefined && (!leftNumber || (top > 0 && number(top - 1, left)))) {
                open(top, left, [above, left, top - 1, left]);
            } else if (before !== undefined) open(top, left, [top, before, top, left - 1]);
            else open(top, left);
        }
    }
    if (sums.size === 0) return;
    const ops = typedCells(ctx.book, sheet, [...sums.values()]);
    if (typeof ops === 'string') ctx.warning = ops;
    else apply(ops);
}
