// The pixel box a rect of lines covers on the grid, from the lines' edges as the view lays them out. The overlay places
// what it draws over the grid by it, such as a range a formula picks or a found cell.

import { isNumber } from 'es-toolkit/compat';
import type { Context } from '../context';

export function rangeBox(
    ctx: Pick<Context, 'visibledatarow' | 'visibledatacolumn'>,
    r1: number,
    r2: number,
    c1: number,
    c2: number,
) {
    const row = ctx.visibledatarow[r2];
    const rowTop = r1 === 0 ? 0 : ctx.visibledatarow[r1 - 1];
    const col = ctx.visibledatacolumn[c2];
    const columnLeft = c1 === 0 ? 0 : ctx.visibledatacolumn[c1 - 1];

    if (isNumber(row) && isNumber(rowTop) && isNumber(col) && isNumber(columnLeft)) {
        return {
            left: columnLeft,
            width: col - columnLeft - 1,
            top: rowTop,
            height: row - rowTop - 1,
        };
    }
    return null;
}
