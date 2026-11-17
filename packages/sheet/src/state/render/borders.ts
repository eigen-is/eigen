// Cell borders from the sides each cell's look holds, drawn over the finished cells. A cell of a merge shows only the
// sides on the merge's outer edge, and its diagonal is the first cell's.

import { BORDER_STYLES, mergeEdgeSides } from '@workspace/lib/sheets';
import type { CellBorderSides } from '@workspace/lib/sheets/types';
import { colEndX, colStartX, HALF_PIXEL, rowEndY, rowStartY } from './geometry';
import { overflowColIn } from './overflow';
import type { RenderPass } from './types';

// Fallback paint for an unknown border ordinal: a plain 1px solid line.
const DEFAULT_DASH = { dash: [0], lineWidth: 1 };

function setLineDash(
    canvasborder: CanvasRenderingContext2D,
    type: number,
    hv: string,
    moveX: number,
    moveY: number,
    toX: number,
    toY: number,
) {
    const { dash, lineWidth } = BORDER_STYLES[type] ?? DEFAULT_DASH;
    canvasborder.setLineDash(dash);
    canvasborder.beginPath();

    // `medium` (lineWidth 2) nudges the stroke half a pixel across its own axis for a crisp line.
    if (lineWidth === 2) {
        if (hv === 'h') {
            canvasborder.moveTo(moveX, moveY - 0.5);
            canvasborder.lineTo(toX, toY - 0.5);
        } else {
            canvasborder.moveTo(moveX - 0.5, moveY);
            canvasborder.lineTo(toX - 0.5, toY);
        }
    } else {
        canvasborder.moveTo(moveX, moveY);
        canvasborder.lineTo(toX, toY);
    }
    canvasborder.lineWidth = lineWidth;
}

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
        offsetLeft: oL,
        offsetTop: oT,
    } = pass;

    const renderBorder = (
        style: number,
        color: string,
        dir: string,
        moveX: number,
        moveY: number,
        toX: number,
        toY: number,
    ) => {
        renderCtx.save();
        setLineDash(renderCtx, style, dir, moveX, moveY, toX, toY);
        renderCtx.strokeStyle = color;
        renderCtx.stroke();
        renderCtx.closePath();
        renderCtx.restore();
    };

    // The sides of each cell in view that shows one, by row then column, the order a neighbour's side is read in.
    const width = colEnd - colStart + 1;
    const placeOf = (r: number, c: number) => (r - rowStart) * width + c - colStart;
    const bordered = new Map<number, { r: number; c: number; sides: CellBorderSides }>();
    for (const { r0, c0, r1, c1, look } of sheet.lookSpans([rowStart, colStart, rowEnd, colEnd])) {
        const { bdl: l, bdr: r, bdt: t, bdb: b, bdd: s } = look;
        if (!l && !r && !t && !b && !s) continue;
        const own: CellBorderSides = { l, r, t, b, s };
        for (let row = r0; row <= r1; row += 1) {
            for (let column = c0; column <= c1; column += 1) {
                const merge = mergeAt(row, column);
                const sides = merge
                    ? mergeEdgeSides(
                          own,
                          { r: merge[0], c: merge[1], rs: merge[2] - merge[0] + 1, cs: merge[3] - merge[1] + 1 },
                          row,
                          column,
                      )
                    : own;
                if (sides) bordered.set(placeOf(row, column), { r: row, c: column, sides });
            }
        }
    }
    const sidesAt = (r: number, c: number) =>
        c <= colEnd && r <= rowEnd ? bordered.get(placeOf(r, c))?.sides : undefined;

    for (const { r: bdRow, c: bdCol, sides: bdInfo } of [...bordered.values()].sort((a, b) => a.r - b.r || a.c - b.c)) {
        if (sheet.row(bdRow).hidden || sheet.column(bdCol).hidden) continue;

        const startY = rowStartY(sheetCtx.visibledatarow, bdRow, scrollHeight);
        const startX = colStartX(sheetCtx.visibledatacolumn, bdCol, scrollWidth);
        const endY = rowEndY(sheetCtx.visibledatarow, bdRow, scrollHeight);
        const endX = colEndX(sheetCtx.visibledatacolumn, bdCol, scrollWidth);

        const leftX = startX - 2 + HALF_PIXEL + oL;
        const rightX = endX - 2 + HALF_PIXEL + oL;
        const topY = startY + oT;
        const bottomY = endY - 2 + HALF_PIXEL + oT;

        const overflowInfo = overflowColIn(pass.cellOverflowMap, bdRow, bdCol, colEnd);

        const notOverflowOrFirst = !overflowInfo.colIn || overflowInfo.stc === bdCol;

        if (bdInfo.s && notOverflowOrFirst) {
            const merge = mergeAt(bdRow, bdCol);
            let slashEndX = rightX;
            let slashEndY = bottomY;
            if (merge && merge[0] === bdRow && merge[1] === bdCol) {
                slashEndX = colEndX(sheetCtx.visibledatacolumn, merge[3], scrollWidth) - 2 + HALF_PIXEL + oL;
                slashEndY = rowEndY(sheetCtx.visibledatarow, merge[2], scrollHeight) - 2 + HALF_PIXEL + oT;
            }
            renderBorder(bdInfo.s.style, bdInfo.s.color, 'v', leftX, topY, slashEndX, slashEndY);
        }

        if (bdInfo.l && notOverflowOrFirst) {
            renderBorder(bdInfo.l.style, bdInfo.l.color, 'v', leftX, topY - 1, leftX, bottomY);
        }

        // Two neighbors can each declare the shared edge (A1.r vs B1.l) with different styles —
        // common after xlsx import. Both paint the same pixel line, so the last stroke wins, and
        // the walk order would flip which is last as the viewport changes — the edge changes
        // color on zoom. Deterministic rule: the higher-index neighbor's facing side wins, so skip
        // this cell's right/bottom when the neighbor past it declares its opposite (its left/top).
        if (bdInfo.r && (!overflowInfo.colIn || overflowInfo.colLast) && !sidesAt(bdRow, bdCol + 1)?.l) {
            renderBorder(bdInfo.r.style, bdInfo.r.color, 'v', rightX, topY - 1, rightX, bottomY);
        }

        if (bdInfo.t) {
            const tY = startY - 1 + HALF_PIXEL + oT;
            renderBorder(bdInfo.t.style, bdInfo.t.color, 'h', leftX, tY, rightX, tY);
        }

        if (bdInfo.b && !sidesAt(bdRow + 1, bdCol)?.t) {
            renderBorder(bdInfo.b.style, bdInfo.b.color, 'h', leftX, bottomY, rightX, bottomY);
        }
    }
}
