// A copy of the grid's selection, from ⌘C or a menu, and a cut, from ⌘X or a menu, which writes nothing until a paste
// moves its cells. handleCopy refuses a range that cuts through a merged cell, and several ranges that don't line up
// or whose conditional formats would not survive the paste; a cut takes one range. It hands the rest to copy, and
// ends a format painter that was on.

import type { Rect } from '@workspace/lib/sheets/ops';
import { within } from '@workspace/lib/sheets/rect';
import type { SingleRange } from '../../engine/types';
import type { Context } from '../context';
import { copy } from '../modules/clipboard';
import type { RuleRead } from '../modules/condition-format';
import { conditionalStyles } from '../modules/condition-format';
import { selectIsOverlap } from '../modules/selection';
import { cancelPaintModel } from '../modules/toolbar';

export function handleCopy(ctx: Context, cut = false) {
    cancelPaintModel(ctx);

    const ranges = ctx.selections ?? [];
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (ranges.length === 0 || !sheet) return;
    const rects = ranges.map(({ row, column }): Rect => [row[0], column[0], row[1], column[1]]);
    if (rects.some((rect) => sheet.mergesIn(rect).some((merge) => !within(merge, rect)))) return;
    if (cut && ranges.length > 1) {
        ctx.warning = "This action won't work on multiple selections.";
        return;
    }
    if (ranges.length > 1 && (holdsConditionalFormat(ctx, rects) || !linedUp(ranges) || selectIsOverlap(ctx))) return;

    copy(ctx, cut);
}

// A read-only grid moves nothing, so its cut is a copy.
export function handleCut(ctx: Context) {
    handleCopy(ctx, ctx.allowEdit);
}

// A formula rule whose answers are still on their way may color a cell, so it refuses.
function holdsConditionalFormat(ctx: Context, rects: readonly Rect[]): boolean {
    const read: RuleRead = { late: false };
    return Object.keys(conditionalStyles(ctx, rects, read)).length > 0 || read.late;
}

// Several ranges paste as one block only when they all span the same rows or the same columns.
function linedUp([first, ...rest]: readonly SingleRange[]): boolean {
    const same = (a: number[], b: number[]) => a[0] === b[0] && a[1] === b[1];
    return rest.every(({ row }) => same(row, first.row)) || rest.every(({ column }) => same(column, first.column));
}
