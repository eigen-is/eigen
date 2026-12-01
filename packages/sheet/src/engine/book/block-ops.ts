// The builders a writer shares to land blocks of cells, pure over a sheet's handle: what each cell of a landing holds
// and the look it wears, as two parts so a writer can take the looks alone; the tiling a fill and a paste share; the
// rows every writer skips, those the filter leaves out, while a row hidden by hand is written, as in Excel; and the
// merges a block would cut, or one made over cells, with what it covers emptied.

import type { CellAttrs, FormatOp, InputContent, InputOp, Op, Placed, Rect, Span } from '@workspace/lib/sheets/ops';
import { LOOK_KEYS, textIndex } from '@workspace/lib/sheets/ops';
import { within } from '@workspace/lib/sheets/rect';
import type { Sheet } from './handle';

// A rectangle of cells that all take what the cell at `from` holds and wears.
export type Landing = { rect: Rect; from: readonly [row: number, column: number] };

// One format for each look the landings wear, set whole, which a batch lists before its input.
export function blockLooks(sheet: Sheet, landings: readonly Landing[]): FormatOp[] {
    const worn = new Map<Readonly<CellAttrs>, Rect[]>();
    for (const { rect, from } of landings) {
        const look = sheet.look(from[0], from[1]);
        const ranges = worn.get(look);
        if (ranges) ranges.push(rect);
        else worn.set(look, [rect]);
    }
    return [...worn].map(([look, ranges]): FormatOp => {
        const clear = LOOK_KEYS.filter((key) => look[key] === undefined);
        return { kind: 'format', sheet: sheet.id, ranges, set: { ...look }, clear };
    });
}

// The input that writes what the landings hold: rectangles as runs, single cells listed in column order.
export function blockInput(sheet: Sheet, landings: readonly Landing[]): InputOp {
    const texts = new Map<string, number>();
    const input: InputOp = { kind: 'input', sheet: sheet.id };
    const runs: [Rect, InputContent | null][] = [];
    const cells: Placed<InputContent | null>[] = [];
    for (const { rect, from } of landings) {
        const held = sheet.content(from[0], from[1]);
        let content: InputContent | null = null;
        if (held) {
            const { f, ...rest } = held;
            content = f === undefined ? rest : { ...rest, f: textIndex(texts, f) };
        }
        if (rect[0] === rect[2] && rect[1] === rect[3]) cells.push([rect[0], rect[1], content]);
        else runs.push([rect, content]);
    }
    if (texts.size > 0) input.texts = [...texts.keys()];
    if (runs.length > 0) input.runs = runs;
    if (cells.length > 0) input.cells = cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    return input;
}

// Whether the rectangle holds part of a merge, which an edit over it would cut in two.
export function cutsMerge(sheet: Sheet, rect: Rect): boolean {
    return sheet.mergesIn(rect).some((merge) => !within(merge, rect));
}

// The rows a writer skips: those the filter leaves out, in no order, and possibly overlapping.
export function filteredRows(sheet: Sheet): Span[] {
    return [...sheet.records('filterColumn').values()].flatMap(({ rows }) => rows);
}

// The runs of the lines from `first` to `last` outside the spans `out`, ascending.
export function runsOutside(first: number, last: number, out: readonly Span[]): Span[] {
    const runs: Span[] = [];
    let next = first;
    for (const [start, end] of [...out].sort((a, b) => a[0] - b[0])) {
        if (start > last) break;
        if (start > next) runs.push([next, start - 1]);
        next = Math.max(next, end + 1);
    }
    if (next <= last) runs.push([next, last]);
    return runs;
}

// One lane of a tiling from `origin`: each line of `runs` takes the source cell of its place, and joins the landing
// before it where its source cell repeats the one before. A landing is its first and last line and that cell's index.
export function tileLane(
    origin: number,
    repeats: readonly boolean[],
    runs: readonly Span[],
): [first: number, last: number, index: number][] {
    const thick = repeats.length;
    // How many lines on from each source cell the next one is that does not repeat, Infinity when all do.
    const gap = new Array<number>(thick).fill(Number.POSITIVE_INFINITY);
    for (let index = 2 * thick - 1, next = Number.POSITIVE_INFINITY; index >= 0; index -= 1) {
        next = repeats[index % thick] ? next + 1 : 0;
        gap[index % thick] = next;
    }
    const tile = (at: number) => (((at - origin) % thick) + thick) % thick;
    const landings: [number, number, number][] = [];
    for (const [start, end] of runs) {
        for (let from = start, to = start; from <= end; from = to + 1) {
            to = Math.min(end, from + gap[tile(from + 1)]);
            landings.push([from, to, tile(from)]);
        }
    }
    return landings;
}

// A merge `id` made over `rect`: the merges wholly inside it go first, and every cell it covers but its corner is
// emptied, as Excel keeps only the top-left value. A merge that reaches outside is left for the store to refuse.
export function mergeOps(sheet: Sheet, id: string, rect: Rect): Op[] {
    const [top, left, bottom, right] = rect;
    const ops: Op[] = [];
    for (const [other, { rect: merge }] of sheet.records('merge')) {
        if (within(merge, rect)) ops.push({ kind: 'record', sheet: sheet.id, type: 'merge', id: other });
    }
    ops.push({ kind: 'record', sheet: sheet.id, type: 'merge', id, set: { rect }, whole: 1 });
    const covered: [Rect, null][] = [];
    if (right > left) covered.push([[top, left + 1, top, right], null]);
    if (bottom > top) covered.push([[top + 1, left, bottom, right], null]);
    if (covered.length > 0) ops.push({ kind: 'input', sheet: sheet.id, runs: covered });
    return ops;
}
