// Cell borders from the sides each cell's look holds, drawn over the finished cells. A cell of a merge shows only the
// sides on the merge's outer edge, and its diagonal is the first cell's. Text spilling across cells keeps only the
// outer sides of its span.

import { BORDER_STYLES, lookBorderSides, mergeEdgeSides } from '@workspace/lib/sheets';
import type { BorderSide, CellBorderSides } from '@workspace/lib/sheets/types';
import { byRow } from '../utils';
import { colEndX, colStartX, HALF_PIXEL, rowEndY, rowStartY } from './geometry';
import { overflowAt } from './overflow';
import type { RenderPass } from './types';

// Fallback paint for an unknown border ordinal: a plain 1px solid line.
const DEFAULT_DASH = { dash: [0], lineWidth: 1 };

export function drawCellBorders(pass: RenderPass) {
    const {
        sheetCtx,
        sheet,
        mergeAt,
        renderCtx,
        rowStart,
        rowEnd,
        colStart,
        colEnd,
        scrollWidth,
        scrollHeight,
        offsetLeft,
        offsetTop,
    } = pass;

    // Neighboring sides mostly share a look, so the canvas takes a style or a color only where it changes.
    let heldStyle: number | undefined;
    let heldColor: string | undefined;
    const renderBorder = (
        { style, color }: BorderSide,
        axis: 'h' | 'v',
        moveX: number,
        moveY: number,
        toX: number,
        toY: number,
    ) => {
        const { dash, lineWidth } = BORDER_STYLES[style] ?? DEFAULT_DASH;
        if (heldStyle !== style) {
            renderCtx.setLineDash(dash);
            renderCtx.lineWidth = lineWidth;
            heldStyle = style;
        }
        if (heldColor !== color) {
            renderCtx.strokeStyle = color;
            heldColor = color;
        }
        // `medium` (lineWidth 2) nudges the stroke half a pixel across its own axis for a crisp line.
        const nudge = lineWidth === 2 ? 0.5 : 0;
        const dx = axis === 'v' ? nudge : 0;
        const dy = axis === 'h' ? nudge : 0;
        renderCtx.beginPath();
        renderCtx.moveTo(moveX - dx, moveY - dy);
        renderCtx.lineTo(toX - dx, toY - dy);
        renderCtx.stroke();
    };

    // The sides of each cell on screen that has one: a cell out of sight takes no edge from its neighbor.
    const width = colEnd - colStart + 1;
    const placeOf = (r: number, c: number) => (r - rowStart) * width + c - colStart;
    const bordered = new Map<number, { r: number; c: number; sides: CellBorderSides }>();
    for (const { r0, c0, r1, c1, look } of pass.lookSpans) {
        const own = lookBorderSides(look);
        if (!own) continue;
        for (let row = r0; row <= r1; row += 1) {
            if (sheet.isRowOut(row)) continue;
            for (let column = c0; column <= c1; column += 1) {
                if (sheet.column(column).hidden) continue;
                const merge = mergeAt(row, column);
                const sides = merge ? mergeEdgeSides(own, merge, row, column) : own;
                if (sides) bordered.set(placeOf(row, column), { r: row, c: column, sides });
            }
        }
    }
    const sidesAt = (r: number, c: number) =>
        c <= colEnd && r <= rowEnd ? bordered.get(placeOf(r, c))?.sides : undefined;

    renderCtx.save();
    for (const { r: row, c: column, sides } of [...bordered.values()].sort(byRow)) {
        const startY = rowStartY(sheetCtx.visibledatarow, row, scrollHeight);
        const startX = colStartX(sheetCtx.visibledatacolumn, column, scrollWidth);
        const endY = rowEndY(sheetCtx.visibledatarow, row, scrollHeight);
        const endX = colEndX(sheetCtx.visibledatacolumn, column, scrollWidth);

        const leftX = startX - 2 + HALF_PIXEL + offsetLeft;
        const rightX = endX - 2 + HALF_PIXEL + offsetLeft;
        const topY = startY + offsetTop;
        const bottomY = endY - 2 + HALF_PIXEL + offsetTop;

        const overflow = overflowAt(pass.cellOverflowMap, row, column, colEnd);
        const spanStart = !overflow || overflow.stc === column;

        if (sides.s && spanStart) {
            const merge = mergeAt(row, column);
            let slashEndX = rightX;
            let slashEndY = bottomY;
            if (merge && merge[0] === row && merge[1] === column) {
                slashEndX = colEndX(sheetCtx.visibledatacolumn, merge[3], scrollWidth) - 2 + HALF_PIXEL + offsetLeft;
                slashEndY = rowEndY(sheetCtx.visibledatarow, merge[2], scrollHeight) - 2 + HALF_PIXEL + offsetTop;
            }
            renderBorder(sides.s, 'v', leftX, topY, slashEndX, slashEndY);
        }

        if (sides.l && spanStart) {
            renderBorder(sides.l, 'v', leftX, topY - 1, leftX, bottomY);
        }

        // Where two neighbors both set their shared edge, the later one's side wins, so the edge keeps its color
        // however the view moves: this cell's right or bottom gives way to the next cell's left or top.
        if (sides.r && (!overflow || overflow.last) && !sidesAt(row, column + 1)?.l) {
            renderBorder(sides.r, 'v', rightX, topY - 1, rightX, bottomY);
        }

        if (sides.t) {
            const tY = startY - 1 + HALF_PIXEL + offsetTop;
            renderBorder(sides.t, 'h', leftX, tY, rightX, tY);
        }

        if (sides.b && !sidesAt(row + 1, column)?.t) {
            renderBorder(sides.b, 'h', leftX, bottomY, rightX, bottomY);
        }
    }
    renderCtx.restore();
}
