// Whether a range holds only part of a merged cell, such as a format painter source that cuts through a merge, which
// the painter refuses. It reads the current sheet's merges from the book.

import { cutsMerge } from '../../engine/book/block-ops';
import type { Context } from '../context';

export function hasPartMC(ctx: Context, r1: number, r2: number, c1: number, c2: number) {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    return sheet !== undefined && cutsMerge(sheet, [r1, c1, r2, c2]);
}
