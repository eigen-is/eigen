// The writers that land blocks of cells: `fill` repeats a source rectangle over the rest of a target, as Ctrl+D,
// Ctrl+R and the fill handle do, and `blockOps` is the batch that writes landings, what each cell of a block holds and
// the look it wears. A formula lands as its stored text, which names its cells by their distance, so it reads the
// cells beside each landing. A fill copies: it continues no series, and lands on the lines on screen only.

import type { CellAttrs, FormatOp, InputContent, InputOp, Op, Placed, Rect, Span } from '@workspace/lib/sheets/ops';
import { LOOK_KEYS, textIndex } from '@workspace/lib/sheets/ops';
import { isEqual } from 'es-toolkit';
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
// source and shares its rows or its columns. A hidden line, a row the filter leaves out, and a cell a merge covers past
// its corner take their place in the tiling and no landing, as in Excel. The selection is the caller's.
export function fill(ctx: Context, apply: Apply, source: Rect, target: Rect): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    const [top, left, bottom, right] = source;
    // A fill walks lanes, the columns of a fill down and the rows of one across, each along the tiling.
    const down = target[1] === left && target[3] === right;
    const [first, last, start, end] = down ? [target[0], target[2], top, bottom] : [target[1], target[3], left, right];
    const thick = end - start + 1;
    const hiddenColumns = sheet.lines('columns').flatMap(([span, { hidden }]) => (hidden === 1 ? [span] : []));
    const rowsOut = [
        ...sheet.lines('rows').flatMap(([span, { hidden }]) => (hidden === 1 ? [span] : [])),
        ...[...sheet.records('filterColumn').values()].flatMap(({ rows }) => rows),
    ];
    const alongOut = [...(down ? rowsOut : hiddenColumns), [start, end] as const];
    const covered = new Map<number, Span[]>();
    for (const [mergeTop, mergeLeft, mergeBottom, mergeRight] of sheet.mergesIn(target)) {
        const [corner, lastLane, from, to] = down
            ? [mergeLeft, mergeRight, mergeTop, mergeBottom]
            : [mergeTop, mergeBottom, mergeLeft, mergeRight];
        for (let lane = corner; lane <= lastLane; lane += 1) {
            const spans = covered.get(lane) ?? [];
            spans.push([lane === corner ? from + 1 : from, to]);
            covered.set(lane, spans);
        }
    }
    const landings: Landing[] = [];
    const [firstLane, lastLane] = down ? [target[1], target[3]] : [target[0], target[2]];
    for (const [laneStart, laneEnd] of shownRuns(firstLane, lastLane, down ? hiddenColumns : rowsOut)) {
        for (let lane = laneStart; lane <= laneEnd; lane += 1) {
            const cell = (at: number) => (down ? ([at, lane] as const) : ([lane, at] as const));
            // Whether each source cell holds and wears what the one before it in the tiling does, so one run lands both.
            const repeats = Array.from({ length: thick }, (_, index) => {
                const here = cell(start + index);
                const before = cell(start + ((index + thick - 1) % thick));
                return (
                    sheet.look(...here) === sheet.look(...before) &&
                    isEqual(sheet.content(...here), sheet.content(...before))
                );
            });
            // How many lines on from each source cell the next one is that does not repeat, Infinity when all do.
            const gap = new Array<number>(thick).fill(Number.POSITIVE_INFINITY);
            for (let index = 2 * thick - 1, next = Number.POSITIVE_INFINITY; index >= 0; index -= 1) {
                next = repeats[index % thick] ? next + 1 : 0;
                gap[index % thick] = next;
            }
            const tile = (at: number) => (((at - start) % thick) + thick) % thick;
            for (const [runStart, runEnd] of shownRuns(first, last, [...alongOut, ...(covered.get(lane) ?? [])])) {
                for (let from = runStart, to = runStart; from <= runEnd; from = to + 1) {
                    to = Math.min(runEnd, from + gap[tile(from + 1)]);
                    landings.push({
                        rect: down ? [from, lane, to, lane] : [lane, from, lane, to],
                        from: cell(start + tile(from)),
                    });
                }
            }
        }
    }
    if (landings.length > 0) apply(blockOps(sheet, landings));
}

// The runs of the lines from `first` to `last` outside the spans `out`, ascending.
function shownRuns(first: number, last: number, out: readonly Span[]): Span[] {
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
