// The backgrounds of the grid canvas, painted before any cell's text or marks: first the fill each cell's own look has,
// a rectangle for each span of cells that share a look, then the fills the conditional formats give, over those. The
// pane under them is white already, so a cell with no fill costs nothing. A merge covers its cells later, on its own.

import type { Rect } from '@workspace/lib/sheets/ops';
import { colEndX, colStartX, rowEndY, rowStartY } from './geometry';
import type { RenderPass } from './types';

export function fillCells(pass: RenderPass) {
    const { lookSpans, cfCompute, rowStart, rowEnd, colStart, colEnd } = pass;
    for (const { r0, c0, r1, c1, look } of lookSpans) {
        if (look.bg) fillRange(pass, [r0, c0, r1, c1], look.bg);
    }
    for (let r = rowStart; r <= rowEnd; r += 1) {
        const row = cfCompute[r];
        if (!row) continue;
        // Neighbors of one color are one rectangle, as a rule that colors a whole row gives.
        let from = colStart;
        let color: string | undefined;
        for (let c = colStart; c <= colEnd; c += 1) {
            const next = row[c]?.bg;
            if (next === color) continue;
            if (color) fillRange(pass, [r, from, r, c - 1], color);
            from = c;
            color = next;
        }
        if (color) fillRange(pass, [r, from, r, colEnd], color);
    }
}

// Fills from the grid line before the cells to the one that ends them: a pixel to the left of their edges, and a pixel
// short of the bottom one.
export function fillRange(pass: RenderPass, [top, left, bottom, right]: Rect, color: string) {
    const { sheetCtx, renderCtx, origin } = pass;
    const { visibledatarow, visibledatacolumn } = sheetCtx;
    const x = colStartX(visibledatacolumn, left, 0);
    const y = rowStartY(visibledatarow, top, 0);
    renderCtx.fillStyle = pass.hexOf(color);
    renderCtx.fillRect(
        x + origin.x - 1,
        y + origin.y,
        colEndX(visibledatacolumn, right, 0) - x,
        rowEndY(visibledatarow, bottom, 0) - y - 1,
    );
}
