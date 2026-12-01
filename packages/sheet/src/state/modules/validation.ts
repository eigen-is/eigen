// Whether a range holds only part of a merged cell, such as a format painter source that cuts through a merge, which
// the painter refuses. It reads the current sheet's merges from the book.

import type { Rect } from '@workspace/lib/sheets/ops';
import { within } from '@workspace/lib/sheets/rect';
import type { Context } from '../context';

export function hasPartMC(ctx: Context, r1: number, r2: number, c1: number, c2: number) {
    const rect: Rect = [r1, c1, r2, c2];
    return (
        ctx.book
            .sheet(ctx.currentSheetId)
            ?.mergesIn(rect)
            .some((merge) => !within(merge, rect)) ?? false
    );
}
