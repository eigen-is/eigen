// The writers that land blocks of cells: `fill` repeats a source rectangle over the rest of a target, as Ctrl+D,
// Ctrl+R and the fill handle do, as one batch of what each cell of a landing holds, the look it wears and the rules it
// lies under. A formula lands as its stored text, which names its cells by their distance, so it reads the cells beside
// each landing. A fill copies: it continues no series, and lands on every line but the rows the filter leaves out.

import type { Rect, Span } from '@workspace/lib/sheets/ops';
import { isEqual } from 'es-toolkit';
import type { Landing } from '../../engine/book/block-ops';
import {
    blockInput,
    blockLooks,
    blockRules,
    filteredRows,
    ruleKindsNear,
    runsOutside,
    sameRules,
    tileLane,
} from '../../engine/book/block-ops';
import type { Context } from '../context';
import type { Apply } from '../session';

// Repeats `source` over the rest of `target`, which shares its rows or its columns, tile by tile from its corner. A row
// the filter leaves out and a cell a merge covers past its corner keep their place in the tiling and take nothing.
export function fill(ctx: Context, apply: Apply, source: Rect, target: Rect): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    const [top, left, bottom, right] = source;
    // A fill walks lanes, the columns of a fill down and the rows of one across, each along the tiling.
    const down = target[1] === left && target[3] === right;
    const [first, last, start, end] = down ? [target[0], target[2], top, bottom] : [target[1], target[3], left, right];
    const thick = end - start + 1;
    const filtered = filteredRows(sheet);
    const alongOut = [...(down ? filtered : []), [start, end] as const];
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
    const kinds = ruleKindsNear(sheet, source, sheet, target);
    const landings: Landing[] = [];
    const [firstLane, lastLane] = down ? [target[1], target[3]] : [target[0], target[2]];
    for (const [laneStart, laneEnd] of runsOutside(firstLane, lastLane, down ? [] : filtered)) {
        for (let lane = laneStart; lane <= laneEnd; lane += 1) {
            const cell = (at: number) => (down ? ([at, lane] as const) : ([lane, at] as const));
            // Whether each source cell holds, wears and lies under what the one before it in the tiling does, so one run
            // lands both.
            const repeats = Array.from({ length: thick }, (_, index) => {
                const here = cell(start + index);
                const before = cell(start + ((index + thick - 1) % thick));
                return (
                    sheet.look(...here) === sheet.look(...before) &&
                    isEqual(sheet.content(...here), sheet.content(...before)) &&
                    sameRules(sheet, kinds, here, before)
                );
            });
            const runs = runsOutside(first, last, [...alongOut, ...(covered.get(lane) ?? [])]);
            for (const [from, to, index] of tileLane(start, repeats, runs)) {
                landings.push({
                    rect: down ? [from, lane, to, lane] : [lane, from, lane, to],
                    from: cell(start + index),
                });
            }
        }
    }
    if (landings.length === 0) return;
    const rules = blockRules(sheet, sheet, landings, kinds);
    if (typeof rules === 'string') ctx.warning = rules;
    else apply([...blockLooks(sheet, landings), blockInput(sheet, landings), ...rules]);
}
