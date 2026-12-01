// The paste into the grid, as one batch: the cells this tab copied, with their formulas, looks and merges, tiled over
// a selection that holds the copy a whole number of times; a cut, which moves its cells; a table another program
// wrote, with its looks, merges and row heights; or plain text, tabs between columns and lines between rows, each
// cell read as typed. An image file goes to the host's insert. A paste lands on every row but those the filter leaves
// out, replaces the merges it covers whole, and is refused before it is written where it would cut one in two.

import { isError } from '@workspace/formula/format';
import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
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
import { within } from '@workspace/lib/sheets/rect';
import { isEqual } from 'es-toolkit';
import type { Landing } from '../../../engine/book/block-ops';
import { blockLooks, filteredRows, runsOutside } from '../../../engine/book/block-ops';
import type { Sheet } from '../../../engine/book/handle';
import type { Context } from '../../context';
import { carriedLines } from '../../modules/carry';
import { normalizeSelection } from '../../modules/selection';
import type { Apply } from '../../session';
import type { Selection } from '../../types';
import { cutsMerge, indexed, moveCells, PART_MERGE, typedCells } from '../cells';
import { valueContent } from '../typing';
import { readHtmlTable } from './html-table';

// What a paste reads of the clipboard: a paste event's, or one a menu row filled.
type Clipboard = { getData: (type: string) => string; files: ArrayLike<File> };

type CopyState = NonNullable<Context['copyState']>;

const TOO_LARGE = 'This edit is too large.';
const PAST_GRID = 'This edit would push cells past the last row or column.';

// The one paste of the grid, into one selected range. It is this tab's own copy only when the clipboard's table carries
// its id and the sheet it was copied from is still there.
export function pasteCells(ctx: Context, apply: Apply, clipboard: Clipboard, onImageFile?: (file: File) => void) {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const selection = ctx.selections?.length === 1 ? ctx.selections[0] : undefined;
    if (!sheet || !selection || !ctx.allowEdit) return;
    const html = clipboard.getData('text/html');
    const { copyState } = ctx;
    const copied =
        copyState && html.includes(`data-copy-id="${copyState.id}"`) && ctx.book.sheet(copyState.dataSheetId);
    const [file] = Array.from(clipboard.files);
    if (copyState && copied) {
        if (copyState.cut) pasteCut(ctx, apply, copyState, selection);
        else pasteCopy(ctx, apply, sheet, copied, copyState, selection);
    } else if (/<table\b/i.test(html)) pasteTable(ctx, apply, sheet, html, selection);
    else if (clipboard.files.length === 1 && file.type.startsWith('image')) onImageFile?.(file);
    else pasteText(ctx, apply, sheet, clipboard.getData('text/plain'), selection);
}

// A cut lands once, as a move, and is over: the clipboard still holds its cells, and a next paste lands them as a table.
// A cut a merge or the filter refused stays, so it can land elsewhere.
function pasteCut(
    ctx: Context,
    apply: Apply,
    { dataSheetId, copyRange: [range] }: CopyState,
    { row, column, row_focus, column_focus }: Selection,
) {
    const top = row_focus ?? row[0];
    const left = column_focus ?? column[0];
    const from: Rect = [range.row[0], range.column[0], range.row[1], range.column[1]];
    if (!moveCells(ctx, apply, dataSheetId, from, top, left)) return;
    ctx.copyState = undefined;
    ctx.formulaRangeSelections = [];
    select(ctx, [top, left, top + from[2] - from[0], left + from[3] - from[1]]);
}

// The copy lands its live cells, once or tiled, each formula as its stored key, which names its cells by distance, so
// it reads the cells beside where it lands. A copy of several ranges lands the values of its formulas.
function pasteCopy(ctx: Context, apply: Apply, sheet: Sheet, copied: Sheet, copyState: CopyState, at: Selection) {
    const lines = carriedLines(ctx, copied.id, copyState.copyRange);
    if (!lines || lines.rows.length === 0) return;
    const { rows, columns } = lines;
    const [top, bottom] = at.row;
    const [left, right] = at.column;
    const tiled = (bottom - top + 1) % rows.length === 0 && (right - left + 1) % columns.length === 0;
    const target: Rect = tiled
        ? [top, left, bottom, right]
        : [top, left, top + rows.length - 1, left + columns.length - 1];
    if (refused(ctx, sheet, target)) return;
    const values = copyState.copyRange.length > 1;
    const read = (row: number, column: number): CellContent | null => {
        const held = copied.content(row, column);
        if (!values || held?.f === undefined) return held;
        const { f: _, v: __, ...rest } = held;
        const value = copied.value(row, column);
        return value === null ? null : isError(value) ? { ...rest, v: value.text, e: 1 } : { ...rest, v: value };
    };
    const filtered = (row: number) => sheet.row(row).filtered === 1;
    const landings: Landing[] = [];
    const contents: (CellContent | null)[] = [];
    const tiles: [number, number][] = [];
    for (let row = top; row <= target[2]; row += rows.length) {
        for (let column = left; column <= target[3]; column += columns.length) tiles.push([row, column]);
    }
    for (const [tileTop, tileLeft] of tiles) {
        for (const [j, from] of columns.entries()) {
            const column = tileLeft + j;
            // The cells down a column that hold and wear what the one above holds and wears land as one run.
            let run: { first: number; last: number; at: number; content: CellContent | null } | undefined;
            for (const [i, at] of rows.entries()) {
                const row = tileTop + i;
                const content = filtered(row) ? undefined : read(at, from);
                if (
                    run &&
                    content !== undefined &&
                    run.last === row - 1 &&
                    copied.look(at, from) === copied.look(run.at, from) &&
                    isEqual(content, run.content)
                ) {
                    run.last = row;
                    continue;
                }
                if (run) {
                    landings.push({ rect: [run.first, column, run.last, column], from: [run.at, from] });
                    contents.push(run.content);
                }
                run = content === undefined ? undefined : { first: row, last: row, at, content };
            }
            if (run) {
                landings.push({ rect: [run.first, column, run.last, column], from: [run.at, from] });
                contents.push(run.content);
            }
        }
    }
    const rowAt = new Map(rows.map((row, i) => [row, i]));
    const columnAt = new Map(columns.map((column, j) => [column, j]));
    const merges: Rect[] = [];
    for (const { row, column } of copyState.copyRange) {
        for (const [mergeTop, mergeLeft, mergeBottom, mergeRight] of copied.mergesIn([
            row[0],
            column[0],
            row[1],
            column[1],
        ])) {
            const [i0, i1, j0, j1] = [
                rowAt.get(mergeTop),
                rowAt.get(mergeBottom),
                columnAt.get(mergeLeft),
                columnAt.get(mergeRight),
            ];
            if (i0 === undefined || i1 === undefined || j0 === undefined || j1 === undefined) continue;
            for (const [tileTop, tileLeft] of tiles) {
                const rect: Rect = [tileTop + i0, tileLeft + j0, tileTop + i1, tileLeft + j1];
                if (!filteredRows(sheet).some(([first, last]) => first <= rect[2] && last >= rect[0]))
                    merges.push(rect);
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
    const looks = blockLooks(copied, landings).map((op): FormatOp => ({ ...op, sheet: sheet.id }));
    land(ctx, apply, sheet, target, [...looks, input(sheet, texts, runs, cells)], merges);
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
            ctx.warning = 'This text is too long.';
            return;
        }
        const [first, start, last, end] = [top + row, left + column, top + row + rows - 1, left + column + columns - 1];
        const read = text === '' ? undefined : valueContent(text);
        const worn = read?.fa && look.fa === undefined ? { ...look, fa: read.fa } : look;
        const parts = runsOutside(first, last, filtered).map(([from, to]): Rect => [from, start, to, end]);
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
    ops.push(input(sheet, new Map(), runs, cells));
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
// than the text, so a text past the bound of a batch could only be refused, and is refused before it is read.
function pasteText(ctx: Context, apply: Apply, sheet: Sheet, text: string, at: Selection) {
    const [top, left] = [at.row[0], at.column[0]];
    if (text === '') return;
    if (text.length > MAX_BATCH_JSON) {
        ctx.warning = TOO_LARGE;
        return;
    }
    const rows = parseTsv(text);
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

// A target past the grid's end, or one that cuts a merge in two, is refused with a notice.
function refused(ctx: Context, sheet: Sheet, target: Rect): boolean {
    if (target[2] >= GRID_ROWS || target[3] >= GRID_COLUMNS) ctx.warning = PAST_GRID;
    else if (cutsMerge(sheet, target)) ctx.warning = PART_MERGE;
    else return false;
    return true;
}

// The input of landed cells, single cells listed in column order.
function input(
    sheet: Sheet,
    texts: ReadonlyMap<string, number>,
    runs: readonly (readonly [Rect, InputContent | null])[],
    cells: Placed<InputContent | null>[],
): InputOp {
    const op: InputOp = { kind: 'input', sheet: sheet.id };
    if (texts.size > 0) op.texts = [...texts.keys()];
    if (runs.length > 0) op.runs = [...runs];
    if (cells.length > 0) op.cells = cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    return op;
}

// The paste's batch, with the merges the target covers deleted first and the ones it brings made last, so no two
// overlap on the way. Once the Session took it, the target is the selection.
function land(ctx: Context, apply: Apply, sheet: Sheet, target: Rect, ops: Op[], merges: readonly Rect[]) {
    const covered = [...sheet.records('merge')].filter(([, { rect }]) => within(rect, target));
    const batch: Op[] = [
        ...covered.map(([id]): Op => ({ kind: 'record', sheet: sheet.id, type: 'merge', id })),
        ...ops,
        ...merges.map(
            (rect): Op => ({
                kind: 'record',
                sheet: sheet.id,
                type: 'merge',
                id: crypto.randomUUID(),
                set: { rect },
                whole: 1,
            }),
        ),
    ];
    if (apply(batch)) select(ctx, target);
}

function select(ctx: Context, [top, left, bottom, right]: Rect) {
    ctx.selections = normalizeSelection(ctx, [
        { row: [top, bottom], column: [left, right], row_focus: top, column_focus: left },
    ]);
}
