// The writers that land blocks of cells: `fill` repeats a source rectangle over the rest of a target, as Ctrl+D,
// Ctrl+R and the fill handle do, as one batch of what each cell of a landing holds, the look it wears, the rules it
// lies under and the merges it makes. A formula lands as its stored text, which names its cells by their distance, so
// it reads the cells beside each landing. A drag of the fill handle continues the series its source starts, as Excel's
// does; Ctrl+D and Ctrl+R copy. A fill lands on every line but the rows the filter leaves out.

import type { Op, Rect } from '@workspace/lib/sheets/ops';
import { within } from '@workspace/lib/sheets/rect';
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
import { refused } from './cells';
import { laneSeries } from './series';

// Repeats `source` over the rest of `target`, which shares its rows or its columns, tile by tile from its corner, or
// continues its series where `series`. As in Excel, the merges the rest covers give way to the source's, made again on
// each tile they fit whole, and a target that would cut a merge in two is refused. A row the filter leaves out keeps
// its place in the tiling and takes nothing.
export function fill(ctx: Context, apply: Apply, source: Rect, target: Rect, series: boolean): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit || refused(ctx, sheet, target)) return;
    const [top, left, bottom, right] = source;
    // A fill walks lanes, the columns of a fill down and the rows of one across, each along the tiling.
    const down = target[1] === left && target[3] === right;
    const [first, last, start, end] = down ? [target[0], target[2], top, bottom] : [target[1], target[3], left, right];
    const thick = end - start + 1;
    const filtered = filteredRows(sheet);
    const runs = runsOutside(first, last, [...(down ? filtered : []), [start, end]]);
    const kinds = ruleKindsNear(sheet, source, sheet, target);
    // The looks and rules land apart from what the cells hold, so a series that differs cell by cell wears runs.
    const worn: Landing[] = [];
    const held: Landing[] = [];
    const [firstLane, lastLane] = down ? [target[1], target[3]] : [target[0], target[2]];
    for (const [laneStart, laneEnd] of runsOutside(firstLane, lastLane, down ? [] : filtered)) {
        for (let lane = laneStart; lane <= laneEnd; lane += 1) {
            const rect = (from: number, to: number): Rect => (down ? [from, lane, to, lane] : [lane, from, lane, to]);
            const cells = Array.from({ length: thick }, (_, index) =>
                down ? ([start + index, lane] as const) : ([lane, start + index] as const),
            );
            const before = (index: number) => (index + thick - 1) % thick;
            const continued = series ? laneSeries(sheet, cells, first < start) : [];
            const wears = cells.map(
                (here, index) =>
                    sheet.look(...here) === sheet.look(...cells[before(index)]) &&
                    sameRules(sheet, kinds, here, cells[before(index)]),
            );
            for (const [from, to, index] of tileLane(start, wears, runs)) {
                worn.push({ rect: rect(from, to), from: cells[index] });
            }
            // A cell of a series repeats no other, so it lands alone.
            const holds = cells.map(
                (here, index) =>
                    !continued[index] &&
                    !continued[before(index)] &&
                    isEqual(sheet.content(...here), sheet.content(...cells[before(index)])),
            );
            for (const [from, to, index] of tileLane(start, holds, runs)) {
                const next = continued[index];
                const round = Math.floor((from < start ? start - 1 - from : from - end - 1) / thick);
                held.push({ rect: rect(from, to), from: cells[index], ...(next && { content: next(round) }) });
            }
        }
    }
    if (held.length === 0) return;
    const rules = blockRules(sheet, sheet, worn, kinds);
    if (typeof rules === 'string') {
        ctx.warning = rules;
        return;
    }
    const covered = [...sheet.records('merge')].filter(([, { rect }]) => within(rect, target) && !within(rect, source));
    const made: Rect[] = [];
    for (const merge of sheet.mergesIn(source)) {
        if (!within(merge, source)) continue;
        const [from, to] = down ? [merge[0], merge[2]] : [merge[1], merge[3]];
        for (let shift = Math.ceil((first - from) / thick) * thick; to + shift <= last; shift += thick) {
            const tile: Rect = down
                ? [from + shift, merge[1], to + shift, merge[3]]
                : [merge[0], from + shift, merge[2], to + shift];
            if (shift !== 0 && !filtered.some(([out, back]) => out <= tile[2] && back >= tile[0])) made.push(tile);
        }
    }
    apply([
        ...covered.map(([id]): Op => ({ kind: 'record', sheet: sheet.id, type: 'merge', id })),
        ...blockLooks(sheet, worn),
        blockInput(sheet, held),
        ...rules,
        ...made.map(
            (rect): Op => ({
                kind: 'record',
                sheet: sheet.id,
                type: 'merge',
                id: crypto.randomUUID(),
                set: { rect },
                whole: 1,
            }),
        ),
    ]);
}
