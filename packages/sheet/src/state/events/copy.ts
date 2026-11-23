// A copy or a cut of the grid's selection, from ⌘C, ⌘X or a menu. handleCopy refuses a range that cuts through a
// merged cell, several ranges that don't line up or whose conditional formats would not survive the paste, and a cut
// over a row a filter hides. It hands the rest to copy, and ends a format painter that was on.

import type { Rect } from '@workspace/lib/sheets/ops';
import { within } from '@workspace/lib/sheets/rect';
import type { SingleRange } from '../../engine/types';
import type { Context } from '../context';
import { movedLines } from '../modules/carry';
import { copy } from '../modules/clipboard';
import type { RuleFrame } from '../modules/condition-format';
import { conditionalStyles, READ_BUDGET_MS } from '../modules/condition-format';
import { selectIsOverlap } from '../modules/selection';
import { cancelPaintModel } from '../modules/toolbar';

export function handleCopy(ctx: Context, { cut = false }: { cut?: boolean } = {}) {
    cancelPaintModel(ctx);

    const ranges = ctx.selections ?? [];
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (ranges.length === 0 || !sheet) return;
    const rects = ranges.map(({ row, column }): Rect => [row[0], column[0], row[1], column[1]]);
    if (rects.some((rect) => sheet.mergesIn(rect).some((merge) => !within(merge, rect)))) return;
    if (ranges.length > 1 && (holdsConditionalFormat(ctx, rects) || !linedUp(ranges) || selectIsOverlap(ctx))) return;
    if (cut && ranges.some((range) => !movedLines(ctx, ctx.currentSheetId, range))) return;

    copy(ctx, { cut });
}

// A read-only grid moves nothing, so its cut is a copy: the clipboard gets the cells and no box promises a move.
export function handleCut(ctx: Context) {
    handleCopy(ctx, { cut: ctx.allowEdit });
}

// A formula rule too slow to answer every cell in READ_BUDGET_MS may color one the rest did not reach, so it refuses.
function holdsConditionalFormat(ctx: Context, rects: readonly Rect[]): boolean {
    const frame: RuleFrame = { until: performance.now() + READ_BUDGET_MS, late: false };
    return Object.keys(conditionalStyles(ctx, rects, frame)).length > 0 || frame.late;
}

// Several ranges paste as one block only when they all span the same rows or the same columns.
function linedUp([first, ...rest]: readonly SingleRange[]): boolean {
    const same = (a: number[], b: number[]) => a[0] === b[0] && a[1] === b[1];
    return rest.every(({ row }) => same(row, first.row)) || rest.every(({ column }) => same(column, first.column));
}
