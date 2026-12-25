// The pixel box a rect of lines covers on the grid, from the lines' edges as the view lays them out. The overlay places
// what it draws over the grid by it, such as a range a formula picks or a found cell.

import type { Context } from '../context';

// Null where a line is not laid out.
export function rangeBox(
    ctx: Pick<Context, 'visibledatarow' | 'visibledatacolumn'>,
    r1: number,
    r2: number,
    c1: number,
    c2: number,
) {
    const top = r1 === 0 ? 0 : ctx.visibledatarow[r1 - 1];
    const bottom = ctx.visibledatarow[r2];
    const left = c1 === 0 ? 0 : ctx.visibledatacolumn[c1 - 1];
    const right = ctx.visibledatacolumn[c2];
    if (![top, bottom, left, right].every(Number.isFinite)) return null;
    return { left, width: right - left - 1, top, height: bottom - top - 1 };
}
