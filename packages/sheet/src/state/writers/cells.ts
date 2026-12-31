// The writers of what cells hold, each one batch: Delete and Clear, a tick box's toggle, a block moved by a drag or a
// cut, Autosum, Split text and Replace. A text they write is read as typed, a formula included. Over a range they
// skip the rows the filter leaves out and write the rows hidden by hand. A block that would pass the grid's end is
// refused before it is written, and so is a clear or a move that would cut a merge in two.

import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import { applyPreserveCase, buildSearchRegex } from '@workspace/lib/doc-search';
import { escapeHtml } from '@workspace/lib/html';
import type { Op, Placed, Rect, Run } from '@workspace/lib/sheets/ops';
import { intersect, sameRect } from '@workspace/lib/sheets/rect';
import type { DocSearchOptions } from '@workspace/lib/types/doc-search';
import { cutsMerge, filteredRows, runsOutside } from '../../engine/book/block-ops';
import type { Sheet } from '../../engine/book/handle';
import { parseCellInput } from '../../engine/format';
import type { Context } from '../context';
import { isCovered, mergeOrCell, rangeLabel, rectOf } from '../modules/cell';
import { openCellEditor, quotedText } from '../modules/cell-editor';
import { rangeColor } from '../modules/color';
import { getCellDataValidation, holdsTickBox, isCheckboxChecked } from '../modules/data-validation';
import { functionCallHtml, plainHtml } from '../modules/formula-editor';
import { createRangeHighlight } from '../modules/formula-range';
import { replaceInRuns } from '../modules/inline-string';
import { matchText, rewritable } from '../modules/search-replace';
import { cellSplitter, splitRows } from '../modules/split-column';
import { REFUSED } from '../notices';
import type { Apply } from '../session';
import type { SearchHighlight } from '../types';
import { deleteFloatingObject } from './objects';
import { typeCell, typedCells } from './typing';

const FILTERED_MOVE = 'Cells in rows a filter hides cannot be moved. Clear the filter first.';
const CHANGED_SPLIT = 'These cells changed, so nothing was split. Try again.';
const NOT_REPLACED = "Some dates and numbers can't be replaced. Edit them in the cell.";

// The walk back over blanks for numbers to sum gives up past this many blank cells.
const MOST_BLANKS = 40;

// A target past the grid's end, or one that cuts a merge in two, is refused with a notice.
export function refused(ctx: Context, sheet: Sheet, target: Rect): boolean {
    if (target[2] >= GRID_ROWS || target[3] >= GRID_COLUMNS) ctx.warning = REFUSED['grid-end'];
    else if (cutsMerge(sheet, target)) ctx.warning = REFUSED['merge-cut'];
    else return false;
    return true;
}

// Delete and Clear contents take what each selected cell holds, a link's underline with it, and leave its format, as in
// Excel. A selection that holds nothing writes nothing; a selected image or chart is deleted instead.
export function clearCells(ctx: Context, apply: Apply): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    if (ctx.activeObject) {
        deleteFloatingObject(ctx, apply, ctx.activeObject);
        return;
    }
    const rects = (ctx.selections ?? []).map(rectOf);
    if (rects.some((rect) => cutsMerge(sheet, rect))) {
        ctx.warning = REFUSED['merge-cut'];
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
    if (!sheet || rule?.type !== 'tickBox' || !holdsTickBox(ctx, row, column)) return false;
    const checked = isCheckboxChecked(rule, sheet.scalar(row, column));
    typeCell(ctx, apply, row, column, checked ? rule.unchecked : rule.checked);
    return true;
}

// Moves the block `from` of the sheet `id` to the current sheet's `toRow` and `toColumn` as one move, the formulas that
// read it following. Refused before it is written past the grid, or where a merge or the filter cuts it on either side.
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

// Cuts each text of the first selected column at the pattern and writes its pieces across `width` columns. A cell of one
// piece is not written, as it can show a rounded number or a formula's result.
export function splitText(ctx: Context, apply: Apply, pattern: string, width: number): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const selection = ctx.selections?.[0];
    if (!sheet || !selection || !ctx.allowEdit) return;
    const [top, bottom] = selection.row;
    const column = selection.column[0];
    const target: Rect = [top, column, bottom, column + width - 1];
    if (target[3] >= GRID_COLUMNS) {
        ctx.warning = REFUSED['grid-end'];
        return;
    }
    const unmerged: Op[] = [];
    for (const [id, { rect }] of sheet.records('merge')) {
        const inside = intersect(rect, target);
        if (!inside || splitRows(sheet, column, inside[0], inside[2]).next().done) continue;
        unmerged.push({ kind: 'record', sheet: sheet.id, type: 'merge', id });
    }
    const split = cellSplitter(pattern, sheet, column);
    const typed: Placed<string>[] = [];
    for (const row of splitRows(sheet, column, top, bottom)) {
        const pieces = split(row);
        if (pieces.length > width) {
            ctx.warning = CHANGED_SPLIT;
            return;
        }
        for (let at = pieces.length > 1 ? 0 : 1; at < width; at += 1) {
            typed.push([row, column + at, quotedText(sheet, row, column + at, pieces[at] ?? '')]);
        }
    }
    const ops = typedCells(ctx.book, sheet, typed);
    if (typeof ops === 'string') ctx.warning = ops;
    else apply([...unmerged, ...ops]);
}

// Replaces the query in each of `cells` that still holds it, on any sheet, and answers how many cells it rewrote. It
// leaves a formula alone, and also a number its text would not give back.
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
    // A function replacement takes the text as it is, so a $1 stays a $1.
    const rewrite = (match: string) => (preserveCase ? applyPreserveCase(match, replacement) : replacement);
    const bySheet = new Map<string, Placed<string | Run[]>[]>();
    for (const { sheetId, r, c } of cells) {
        const sheet = ctx.book.sheet(sheetId);
        if (!sheet || sheet.hasFormula(r, c)) continue;
        const text = matchText(sheet, r, c);
        const replaced = text.replace(regex, rewrite);
        if (replaced === text) continue;
        if (!rewritable(sheet, r, c)) {
            ctx.warning = NOT_REPLACED;
            continue;
        }
        const held = sheet.content(r, c);
        // A text that would read as something else, such as 007 from a file, stays a text.
        const quoted =
            typeof held?.v === 'string' &&
            (held.qp === 1 || text.startsWith('=') || parseCellInput(text, new Date().getFullYear()).value !== text);
        const rewritten = held?.s
            ? replaceInRuns(held.s, regex, rewrite)
            : quotedText(sheet, r, c, replaced, quoted && replaced !== '');
        const typed = bySheet.get(sheetId) ?? [];
        bySheet.set(sheetId, typed);
        typed.push([r, c, rewritten]);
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

// Autosum: on one cell or one merge it opens the editor on a sum of the numbers above or to the left, an empty call with
// none; on a range it writes each sum straight past the range, in one batch.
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
    const referenceTo = ([top, left, bottom, right]: Rect) =>
        rangeLabel(ctx, sheet.id, { row: [top, bottom], column: [left, right] });
    const write = (r: number, c: number, range: Rect) => {
        if (!isCovered(sheet, r, c)) sums.set(`${r}_${c}`, [r, c, `=${call}(${referenceTo(range)})`]);
    };
    const open = (r: number, c: number, range?: Rect) => {
        if (!range) {
            openCellEditor(ctx, r, c, { html: `${functionCallHtml(call)}${plainHtml(')')}`, caret: call.length + 2 });
            return;
        }
        const reference = referenceTo(range);
        const html = `${functionCallHtml(call)}<span class="sheet-formula-functionrange-cell" rangeindex="0" dir="auto" style="color:${rangeColor(0)};">${escapeHtml(reference)}</span>${plainHtml(')')}`;
        if (!openCellEditor(ctx, r, c, { html, caret: call.length + 2 + reference.length })) return;
        createRangeHighlight(ctx, html);
        // A press on the grid then replaces the range, as a pick does.
        ctx.picker.picking = 'cells';
        ctx.picker.changeIndex = 0;
    };
    // One line of cells, the column `line` when `down`, summed over [first, last]: a blank line sums what lies before
    // each of its cells, a line of numbers sums itself into the first free cell past it.
    const sumLine = (down: boolean, line: number, [first, last]: number[], focus: number, blanksSum: boolean) => {
        const cell = (at: number): [number, number] => (down ? [at, line] : [line, at]);
        const numbers = Array.from({ length: last - first + 1 }, (_, at) => number(...cell(first + at)));
        const blank = numbers.every((isNumber, at) => !isNumber && !held(...cell(first + at)));
        if (blank && blanksSum) {
            // From an end of the line, though the active cell can be anywhere in it.
            const from = focus === last ? last : first;
            if (numbersStart(from, line, down) === undefined) {
                const [r, c] = mergeOrCell(sheet, ...cell(focus));
                open(r, c);
                return;
            }
            for (let step = 0; step <= last - first; step += 1) {
                const at = from === first ? first + step : last - step;
                const start = numbersStart(at, line, down);
                if (start === undefined) break;
                const [r, c] = cell(at);
                write(r, c, down ? [r, start, r, line - 1] : [start, c, line - 1, c]);
            }
            return;
        }
        if (!numbers.includes(true)) return;
        // The sum lands on the first free cell past the line, or it would read itself.
        const end = down ? GRID_ROWS : GRID_COLUMNS;
        let at = last + 1;
        while (at < end && (held(...cell(at)) || isCovered(sheet, ...cell(at)))) at += 1;
        if (at < end) write(...cell(at), down ? [first, line, last, line] : [line, first, line, last]);
    };
    for (const { row, column, row_focus, column_focus } of ctx.selections ?? []) {
        const [top, bottom] = row;
        const [left, right] = column;
        if (sameRect(mergeOrCell(sheet, top, left), [top, left, bottom, right])) {
            // It sums the numbers above it, unless only the cell to its left holds a number.
            const above = numbersStart(left, top, false);
            const before = numbersStart(top, left, true);
            const leftNumber = left > 0 && number(top, left - 1);
            if (above !== undefined && (!leftNumber || (top > 0 && number(top - 1, left)))) {
                open(top, left, [above, left, top - 1, left]);
            } else if (before !== undefined) open(top, left, [top, before, top, left - 1]);
            else open(top, left);
        } else if (top !== bottom && left !== right) {
            for (let r = top; r <= bottom; r += 1) sumLine(false, r, column, column_focus ?? left, false);
            for (let c = left; c <= right; c += 1) sumLine(true, c, row, row_focus ?? top, false);
        } else if (top !== bottom) sumLine(true, left, row, row_focus ?? top, true);
        else sumLine(false, top, column, column_focus ?? left, true);
    }
    if (sums.size === 0) return;
    const ops = typedCells(ctx.book, sheet, [...sums.values()]);
    if (typeof ops === 'string') ctx.warning = ops;
    else apply(ops);
}
