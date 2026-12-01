// The writers that land blocks of cells: `fill` repeats a source rectangle over the rest of a target, as Ctrl+D,
// Ctrl+R and the fill handle do, and `blockOps` is the batch that writes landings, what each cell of a block holds and
// the look it wears. A formula lands as its stored text, which names its cells by their distance, so it reads the
// cells beside each landing. A fill copies: it continues no series, and lands on the lines on screen only.

import type { CellAttrs, FormatOp, InputContent, InputOp, Op, Placed, Rect } from '@workspace/lib/sheets/ops';
import { LOOK_KEYS, textIndex } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../engine/book/handle';
import type { Context } from '../context';
import type { Apply } from '../session';

// A rectangle of cells that all take what the cell at `from` holds and wears.
type Landing = { rect: Rect; from: readonly [row: number, column: number] };

// The ops that land every landing, the formats first as a batch lists them: one format for each look, set whole, then
// one input, its rectangles as runs and its single cells listed in column order.
function blockOps(sheet: Sheet, landings: readonly Landing[]): Op[] {
    const texts = new Map<string, number>();
    const input: InputOp = { kind: 'input', sheet: sheet.id };
    const runs: [Rect, InputContent | null][] = [];
    const cells: Placed<InputContent | null>[] = [];
    const worn = new Map<Readonly<CellAttrs>, Rect[]>();
    for (const { rect, from } of landings) {
        const held = sheet.content(from[0], from[1]);
        let content: InputContent | null = null;
        if (held) {
            const { f, ...rest } = held;
            content = f === undefined ? rest : { ...rest, f: textIndex(texts, f) };
        }
        if (rect[0] === rect[2] && rect[1] === rect[3]) cells.push([rect[0], rect[1], content]);
        else runs.push([rect, content]);
        const look = sheet.look(from[0], from[1]);
        const ranges = worn.get(look);
        if (ranges) ranges.push(rect);
        else worn.set(look, [rect]);
    }
    const formats = [...worn].map(([look, ranges]): FormatOp => {
        const clear = LOOK_KEYS.filter((key) => look[key] === undefined);
        return { kind: 'format', sheet: sheet.id, ranges, set: { ...look }, clear };
    });
    if (texts.size > 0) input.texts = [...texts.keys()];
    if (runs.length > 0) input.runs = runs;
    if (cells.length > 0) input.cells = cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    return [...formats, input];
}

// Repeats `source` over the cells of `target` outside it, tile by tile from the source's corner. `target` holds the
// source and shares its rows or its columns. A hidden line, and a row the filter leaves out, takes its place in the
// tiling and no landing, as in Excel. The selection is the caller's.
export function fill(ctx: Context, apply: Apply, source: Rect, target: Rect): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    const [top, left, bottom, right] = source;
    const height = bottom - top + 1;
    const width = right - left + 1;
    const down = target[1] === left && target[3] === right;
    const rows = shownRuns(target[0], target[2], (row) => sheet.isRowOut(row));
    const columns = shownRuns(target[1], target[3], (column) => sheet.column(column).hidden === 1);
    const landings: Landing[] = [];
    // A source one line thick lands as one rectangle on each run of shown lines, any other source cell by cell.
    if (down && height === 1) {
        for (const [start, end] of columns) {
            for (let column = start; column <= end; column += 1) {
                for (const [first, last] of rows) {
                    const from = [top, column] as const;
                    if (first < top) landings.push({ rect: [first, column, Math.min(last, top - 1), column], from });
                    if (last > top) landings.push({ rect: [Math.max(first, top + 1), column, last, column], from });
                }
            }
        }
    } else if (!down && width === 1) {
        for (const [first, last] of rows) {
            for (let row = first; row <= last; row += 1) {
                for (const [start, end] of columns) {
                    const from = [row, left] as const;
                    if (start < left) landings.push({ rect: [row, start, row, Math.min(end, left - 1)], from });
                    if (end > left) landings.push({ rect: [row, Math.max(start, left + 1), row, end], from });
                }
            }
        }
    } else {
        for (const [start, end] of columns) {
            for (let column = start; column <= end; column += 1) {
                for (const [first, last] of rows) {
                    for (let row = first; row <= last; row += 1) {
                        if (row >= top && row <= bottom && column >= left && column <= right) continue;
                        const from = [
                            top + ((((row - top) % height) + height) % height),
                            left + ((((column - left) % width) + width) % width),
                        ] as const;
                        landings.push({ rect: [row, column, row, column], from });
                    }
                }
            }
        }
    }
    if (landings.length > 0) apply(blockOps(sheet, landings));
}

// The runs of the lines from `first` to `last` that are on screen, ascending.
function shownRuns(first: number, last: number, out: (line: number) => boolean): [number, number][] {
    const runs: [number, number][] = [];
    for (let line = first; line <= last; line += 1) {
        if (out(line)) continue;
        const run = runs.at(-1);
        if (run && run[1] === line - 1) run[1] = line;
        else runs.push([line, line]);
    }
    return runs;
}
