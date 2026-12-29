// The paste into the grid, as one batch: the cells this tab copied, with their formulas, looks, merges and rules,
// tiled over a selection that holds the copy a whole number of times, or their values alone, which the worker reads; a
// cut, which moves its cells; a table another program wrote, with its looks and merges; or plain text, each cell read as
// typed. An image file goes to the host's insert. A paste lands on every row but those the filter leaves out, and is
// refused before it is written where it would cut a merge in two.

import { isError } from '@workspace/formula/format';
import { parseTsv } from '@workspace/lib/clipboard';
import { MAX_BATCH_JSON, MAX_TEXT_LENGTH } from '@workspace/lib/sheets/limits';
import type {
    CellAttrs,
    CellContent,
    FormatOp,
    InputContent,
    InputOp,
    Op,
    Placed,
    Rect,
    Span,
} from '@workspace/lib/sheets/ops';
import { LOOK_KEYS } from '@workspace/lib/sheets/ops';
import { isEqual } from 'es-toolkit';
import type { Landing } from '../../../engine/book/block-ops';
import {
    blockLooks,
    blockRules,
    filteredRows,
    MAX_LISTED_CELLS,
    replacingMerges,
    ruleKindsNear,
    runsOutside,
    sameRules,
    tileLane,
} from '../../../engine/book/block-ops';
import type { Sheet } from '../../../engine/book/handle';
import type { Context } from '../../context';
import { carriedLines } from '../../modules/carry';
import { rectOf } from '../../modules/cell';
import { normalizeSelection, rectAround } from '../../modules/selection';
import { NOTICES } from '../../notices';
import type { Apply, Derive } from '../../session';
import type { Selection } from '../../types';
import { endingAt } from '../../utils';
import { shownGrid } from '../../view';
import { moveCells, refused } from '../cells';
import { indexed, TOO_LONG, typedCells, valueContent } from '../typing';
import { readHtmlTable } from './html-table';

// What a paste reads of the clipboard: a paste event's, or one a menu row filled.
type Clipboard = { getData: (type: string) => string; files: ArrayLike<File> };

type CopyState = NonNullable<Context['copyState']>;

const oneLineEnd = (text: string) => text.replace(/\r\n?/g, '\n');

// The one paste of the grid, into one selected range. The clipboard's table names this tab's own copy by its id. A
// values paste brings only text, so it is our copy when it brings the copy's text.
export function pasteCells(
    ctx: Context,
    apply: Apply,
    derive: Derive,
    clipboard: Clipboard,
    valuesOnly: boolean,
    onImageFile?: (file: File) => void,
) {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const selection = ctx.selections?.length === 1 ? ctx.selections[0] : undefined;
    if (!sheet || !selection || !ctx.allowEdit) return;
    const html = clipboard.getData('text/html');
    const text = clipboard.getData('text/plain');
    const copied = ctx.copyState && ctx.book.sheet(ctx.copyState.dataSheetId);
    const copyState = ctx.copyState && copied && grown(ctx.copyState, copied, sheet);
    const [file] = Array.from(clipboard.files);
    if (copyState && html.includes(`data-copy-id="${copyState.id}"`)) {
        if (copyState.cut) pasteCut(ctx, apply, copyState, selection);
        else pasteCopy(ctx, apply, sheet, copied, copyState, selection);
    } else if (valuesOnly && copyState && text !== '' && oneLineEnd(text) === oneLineEnd(copyState.text)) {
        pasteValues(ctx, derive, sheet, copyState, selection);
    } else if (/<table\b/i.test(html)) pasteTable(ctx, apply, sheet, html, selection);
    else if (clipboard.files.length === 1 && file.type.startsWith('image')) onImageFile?.(file);
    else pasteText(ctx, apply, sheet, text, selection);
}

// A whole row or column copied or cut brings what its sheet holds now, also the rows a peer added since. It is as long as
// the longer of its sheet and the one it lands on, so it leaves none of the old cells there, as in Excel.
function grown(copyState: CopyState, copied: Sheet, sheet: Sheet): CopyState {
    const [from, onto] = [shownGrid(copied), shownGrid(sheet)];
    const lastRow = Math.max(from.rows, onto.rows) - 1;
    const lastColumn = Math.max(from.columns, onto.columns) - 1;
    return { ...copyState, copyRange: copyState.copyRange.map((range) => endingAt(range, lastRow, lastColumn)) };
}

// A cut lands once, as a move, and is over: the clipboard still holds its cells, and a next paste lands them as a table.
// A cut a merge or the filter refused stays, so it can land elsewhere.
function pasteCut(
    ctx: Context,
    apply: Apply,
    { dataSheetId, copyRange: [range] }: CopyState,
    { row: [top], column: [left] }: Selection,
) {
    const from = rectOf(range);
    if (!moveCells(ctx, apply, dataSheetId, from, top, left)) return;
    ctx.copyState = undefined;
    ctx.formulaRangeSelections = [];
    select(ctx, [top, left, top + from[2] - from[0], left + from[3] - from[1]]);
}

// The lines a copy carries and the range they land on, tiled over a selection that holds them a whole number of times.
// None, with a notice, where they can't be copied or can't land.
function placeCopy(ctx: Context, sheet: Sheet, { dataSheetId, copyRange }: CopyState, at: Selection) {
    const lines = carriedLines(ctx, dataSheetId, copyRange);
    if (!lines || lines.rows.length === 0) return undefined;
    const { rows, columns } = lines;
    const [top, bottom] = at.row;
    const [left, right] = at.column;
    // Whole columns or rows fit each other whatever their length, as one ends where its own sheet does.
    const wholeColumns = at.column_select && copyRange.every(({ column_select }) => column_select);
    const wholeRows = at.row_select && copyRange.every(({ row_select }) => row_select);
    const height = wholeColumns ? rows.length : bottom - top + 1;
    const width = wholeRows ? columns.length : right - left + 1;
    const tiled = height % rows.length === 0 && width % columns.length === 0;
    const target: Rect = tiled
        ? [top, left, top + height - 1, left + width - 1]
        : [top, left, top + rows.length - 1, left + columns.length - 1];
    return refused(ctx, sheet, target) ? undefined : { rows, columns, target };
}

// The grid may still show old values, so the worker reads the ones to land. As in `land`, a target the filter leaves
// out whole lands nothing.
function pasteValues(ctx: Context, derive: Derive, sheet: Sheet, copyState: CopyState, at: Selection) {
    const placed = placeCopy(ctx, sheet, copyState, at);
    if (!placed) return;
    const { target } = placed;
    if (runsOutside(target[0], target[2], filteredRows(sheet)).length === 0) return;
    if (derive({ kind: 'values', sheet: sheet.id, from: copyState.dataSheetId, ...placed })) select(ctx, target);
}

// The copy lands its live cells and their rules, once or tiled, each formula as its stored key, which names its cells
// by distance, so it reads the cells beside where it lands. A copy of several ranges lands the values of its formulas.
function pasteCopy(ctx: Context, apply: Apply, sheet: Sheet, copied: Sheet, copyState: CopyState, at: Selection) {
    const ranges = copyState.copyRange;
    const placed = placeCopy(ctx, sheet, copyState, at);
    if (!placed) return;
    const { rows, columns, target } = placed;
    const [top, left] = target;
    const values = ranges.length > 1;
    const read = (row: number, column: number): CellContent | null => {
        const held = copied.content(row, column);
        if (!values || held?.f === undefined) return held;
        const { f: _, v: __, ...rest } = held;
        const value = copied.value(row, column);
        return value === null ? null : isError(value) ? { ...rest, v: value.text, e: 1 } : { ...rest, v: value };
    };
    const filtered = filteredRows(sheet);
    const lanes = runsOutside(top, target[2], filtered);
    const source = rectAround(ranges);
    const kinds = ruleKindsNear(copied, source, sheet, target);
    const landings: Landing[] = [];
    const contents: (CellContent | null)[] = [];
    // Each copied column tiles down every column it lands on, as a fill does.
    for (const [j, from] of columns.entries()) {
        const held = rows.map((row) => read(row, from));
        const repeats = rows.map((row, i) => {
            const before = (i + rows.length - 1) % rows.length;
            return (
                copied.look(row, from) === copied.look(rows[before], from) &&
                isEqual(held[i], held[before]) &&
                sameRules(copied, kinds, [row, from], [rows[before], from])
            );
        });
        for (let column = left + j; column <= target[3]; column += columns.length) {
            for (const [first, last, index] of tileLane(top, repeats, lanes)) {
                landings.push({ rect: [first, column, last, column], from: [rows[index], from] });
                contents.push(held[index]);
            }
        }
    }
    const rowAt = new Map(rows.map((row, i) => [row, i]));
    const columnAt = new Map(columns.map((column, j) => [column, j]));
    const merges: Rect[] = [];
    for (const range of ranges) {
        for (const [mergeTop, mergeLeft, mergeBottom, mergeRight] of copied.mergesIn(rectOf(range))) {
            const [i0, i1, j0, j1] = [
                rowAt.get(mergeTop),
                rowAt.get(mergeBottom),
                columnAt.get(mergeLeft),
                columnAt.get(mergeRight),
            ];
            if (i0 === undefined || i1 === undefined || j0 === undefined || j1 === undefined) continue;
            for (let tileTop = top; tileTop <= target[2]; tileTop += rows.length) {
                if (filtered.some(([first, last]) => first <= tileTop + i1 && last >= tileTop + i0)) continue;
                for (let tileLeft = left; tileLeft <= target[3]; tileLeft += columns.length) {
                    merges.push([tileTop + i0, tileLeft + j0, tileTop + i1, tileLeft + j1]);
                }
            }
        }
    }
    const texts = new Map<string, number>();
    const runs: [Rect, InputContent | null][] = [];
    const cells: Placed<InputContent | null>[] = [];
    for (const [index, { rect }] of landings.entries()) {
        const content = contents[index];
        const written = content && indexed(texts, content);
        if (rect[0] === rect[2]) cells.push([rect[0], rect[1], written]);
        else runs.push([rect, written]);
    }
    const rules = blockRules(copied, sheet, landings, kinds);
    if (typeof rules === 'string') {
        ctx.warning = rules;
        return;
    }
    const looks = blockLooks(copied, landings).map((op): FormatOp => ({ ...op, sheet: sheet.id }));
    land(ctx, apply, sheet, target, [...looks, ...input(sheet, texts, runs, cells), ...rules], merges);
}

// A table lands at the selection's corner with the looks it wears, in place of the cells' own, and each of its
// cells' texts read as a value, never as a formula.
function pasteTable(ctx: Context, apply: Apply, sheet: Sheet, html: string, at: Selection) {
    const [top, left] = [at.row[0], at.column[0]];
    const table = readHtmlTable(html);
    if (!table) return;
    const target: Rect = [top, left, top + table.height - 1, left + table.width - 1];
    if (refused(ctx, sheet, target)) return;
    const filtered = filteredRows(sheet);
    const looks = new Map<string, { look: CellAttrs; ranges: Rect[] }>();
    const cells: Placed<InputContent | null>[] = [];
    const runs: [Rect, null][] = [];
    const merges: Rect[] = [];
    for (const { row, column, rows, columns, text, look } of table.cells) {
        if (text.length > MAX_TEXT_LENGTH) {
            ctx.warning = TOO_LONG.text;
            return;
        }
        const [first, start, last, end] = [top + row, left + column, top + row + rows - 1, left + column + columns - 1];
        const parts = runsOutside(first, last, filtered).map(([from, to]): Rect => [from, start, to, end]);
        if (parts.length === 0) continue;
        // The text is what the other program shows, so a date without its year may be of any year and stays text.
        const read = text === '' ? undefined : valueContent(text);
        const worn = read?.fa && look.fa === undefined ? { ...look, fa: read.fa } : look;
        const key = JSON.stringify(worn);
        const wearing = looks.get(key) ?? { look: worn, ranges: [] };
        looks.set(key, wearing);
        wearing.ranges.push(...parts);
        // The cell's text goes to its corner, and every other cell it spans is emptied, as a merge keeps its corner's.
        for (const part of parts) {
            if (part[0] !== first) runs.push([part, null]);
            else {
                cells.push([first, start, read?.content ?? null]);
                if (end > start) runs.push([[first, start + 1, first, end], null]);
                if (part[2] > first) runs.push([[first + 1, start, part[2], end], null]);
            }
        }
        if (parts.length === 1 && parts[0][2] === last && (rows > 1 || columns > 1))
            merges.push([first, start, last, end]);
    }
    const ops: Op[] = [...looks.values()].map(
        ({ look, ranges }): FormatOp => ({
            kind: 'format',
            sheet: sheet.id,
            ranges,
            set: look,
            clear: LOOK_KEYS.filter((key) => look[key] === undefined),
        }),
    );
    ops.push(...input(sheet, new Map(), runs, cells));
    // A row takes the table's height only where it differs, so a row the table leaves at its size keeps its own fit.
    const heights = new Map<number, Span[]>();
    for (const [row, size] of table.heights) {
        const at = top + row;
        const { filtered: out, size: held } = sheet.row(at);
        if (out || (held ?? ctx.defaultrowlen) === size) continue;
        const spans = heights.get(size) ?? [];
        const before = spans.at(-1);
        if (before?.[1] === at - 1) spans[spans.length - 1] = [before[0], at];
        else spans.push([at, at]);
        heights.set(size, spans);
    }
    for (const [size, spans] of heights) {
        ops.push({ kind: 'format', sheet: sheet.id, lines: 'rows', spans, set: { size, custom: 1 } });
    }
    land(ctx, apply, sheet, target, ops, merges);
}

// Text lands at the selection's corner, each cell typed as a person types it, a formula included. Its JSON is longer
// than the text, so a text past the bound of a batch, or of more cells than a batch can list, is refused untyped.
function pasteText(ctx: Context, apply: Apply, sheet: Sheet, text: string, at: Selection) {
    const [top, left] = [at.row[0], at.column[0]];
    if (text === '') return;
    if (text.length > MAX_BATCH_JSON) {
        ctx.warning = NOTICES['too-large'];
        return;
    }
    const rows = parseTsv(text);
    if (rows.reduce((count, row) => count + row.length, 0) > MAX_LISTED_CELLS) {
        ctx.warning = NOTICES['too-large'];
        return;
    }
    const width = rows.reduce((widest, row) => Math.max(widest, row.length), 0);
    const target: Rect = [top, left, top + rows.length - 1, left + width - 1];
    if (refused(ctx, sheet, target)) return;
    const typed: Placed<string>[] = [];
    for (const [i, row] of rows.entries()) {
        if (sheet.row(top + i).filtered) continue;
        for (const [j, cell] of row.entries()) typed.push([top + i, left + j, cell]);
    }
    const ops = typedCells(ctx.book, sheet, typed);
    if (typeof ops === 'string') ctx.warning = ops;
    else land(ctx, apply, sheet, target, ops, []);
}

// The input of landed cells, single cells listed in column order, or none when no cell landed.
function input(
    sheet: Sheet,
    texts: ReadonlyMap<string, number>,
    runs: readonly (readonly [Rect, InputContent | null])[],
    cells: Placed<InputContent | null>[],
): InputOp[] {
    if (runs.length === 0 && cells.length === 0) return [];
    const op: InputOp = { kind: 'input', sheet: sheet.id };
    if (texts.size > 0) op.texts = [...texts.keys()];
    if (runs.length > 0) op.runs = [...runs];
    if (cells.length > 0) op.cells = cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    return [op];
}

// The paste's batch, in place of the merges the target covers, with the ones it brings. Once the Session took it,
// the target is the selection. A target the filter leaves out whole lands nothing.
function land(ctx: Context, apply: Apply, sheet: Sheet, target: Rect, ops: Op[], merges: readonly Rect[]) {
    if (runsOutside(target[0], target[2], filteredRows(sheet)).length === 0) return;
    if (apply(replacingMerges(sheet, target, ops, merges))) select(ctx, target);
}

function select(ctx: Context, [top, left, bottom, right]: Rect) {
    ctx.selections = normalizeSelection(ctx, [
        { row: [top, bottom], column: [left, right], row_focus: top, column_focus: left },
    ]);
}
