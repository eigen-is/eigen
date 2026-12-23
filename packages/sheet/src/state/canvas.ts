// The canvas renderer's entry points. The drawing itself lives in the render passes, such as the cells, the grid
// lines and the borders. drawMain runs them over one rect of one pane, and each pane, or part of one, is its own call
// with its own offsets.

import type { CellAttrs, Rect } from '@workspace/lib/sheets/ops';
import { covers } from '@workspace/lib/sheets/rect';
import { memoize } from 'es-toolkit';
import { checkCF, conditionalStyles } from './modules/condition-format';
import { defaultFont } from './modules/fonts';
import { drawCellBorders } from './render/borders';
import { canvasColors } from './render/colors';
import { fillCells, PAPER } from './render/fills';
import { drawFilterUI } from './render/filter-ui';
import { mainVisibleRange } from './render/geometry';
import { drawColumnHeader, drawRowHeader } from './render/headers';
import { inViewLookup } from './render/in-view';
import { computeCellOverflowMap, overflowReach } from './render/overflow';
import { renderCells } from './render/phases';
import type { Painted, RenderPass } from './render/types';
import { rgbToHex } from './utils';

export class Canvas {
    private canvasElement: HTMLCanvasElement;

    private sheetCtx: Painted;

    public constructor(canvasElement: HTMLCanvasElement, ctx: Painted) {
        this.canvasElement = canvasElement;
        this.sheetCtx = ctx;
    }

    public drawRowHeader(scrollHeight: number, drawHeight: number, offsetTop: number) {
        const renderCtx = this.canvasElement.getContext('2d');
        if (!renderCtx) return;
        drawRowHeader(this.sheetCtx, renderCtx, scrollHeight, drawHeight, offsetTop);
    }

    public drawColumnHeader(scrollWidth: number, drawWidth: number, offsetLeft: number) {
        const renderCtx = this.canvasElement.getContext('2d');
        if (!renderCtx) return;
        drawColumnHeader(this.sheetCtx, renderCtx, scrollWidth, drawWidth, offsetLeft);
    }

    public drawMain({
        scrollWidth,
        scrollHeight,
        drawWidth,
        drawHeight,
        offsetLeft,
        offsetTop,
    }: {
        scrollWidth: number;
        scrollHeight: number;
        drawWidth: number;
        drawHeight: number;
        offsetLeft: number;
        offsetTop: number;
    }) {
        const sheet = this.sheetCtx.book.sheet(this.sheetCtx.currentSheetId);
        if (!sheet) return;

        const renderCtx = this.canvasElement.getContext('2d');
        if (!renderCtx) return;

        renderCtx.save();
        renderCtx.scale(this.sheetCtx.devicePixelRatio, this.sheetCtx.devicePixelRatio);

        const { start: rowStart, end: rowEnd } = mainVisibleRange(
            this.sheetCtx.visibledatarow,
            scrollHeight,
            drawHeight,
        );
        const { start: colStart, end: colEnd } = mainVisibleRange(
            this.sheetCtx.visibledatacolumn,
            scrollWidth,
            drawWidth,
        );

        const lastRowBottom = this.sheetCtx.visibledatarow[rowEnd];
        const lastColRight = this.sheetCtx.visibledatacolumn[colEnd];

        renderCtx.fillStyle = PAPER;
        renderCtx.fillRect(offsetLeft - 1, offsetTop - 1, lastColRight - scrollWidth, lastRowBottom - scrollHeight);
        renderCtx.font = defaultFont();
        renderCtx.fillStyle = canvasColors(this.canvasElement).cellText;

        // The records over the window, read once: the text overflow reads merges and rules past its sides too.
        const window: Rect = [rowStart, colStart, rowEnd, colEnd];
        const lastColumn = this.sheetCtx.visibledatacolumn.length - 1;
        const reach = overflowReach(window, lastColumn);
        // The overflow walks the merges along its reach as a list; the cells in view ask of one through the grid.
        const merges = sheet.mergesIn(reach);
        const mergeAt = inViewLookup(
            window,
            merges.map((merge) => ({ ranges: [merge], value: merge })),
        );
        const validationAt = inViewLookup(
            window,
            sheet.rulesIn('validation', reach).map(({ rule, ranges }) => ({ ranges, value: rule.rule })),
        );
        // A cell's first comment by id has its mark: the list comes by id, and a later item wins.
        const commentAt = inViewLookup(
            window,
            sheet
                .commentsIn(window)
                .toReversed()
                .map(({ id, row, column }) => ({ ranges: [[row, column, row, column] as const], value: id })),
        );
        // A cell's look in view is one read of a grid laid out from the spans, not two searches of the bands.
        const lookSpans = [...sheet.lookSpans(window)];
        const width = colEnd - colStart + 1;
        const looks = new Array<Readonly<CellAttrs>>((rowEnd - rowStart + 1) * width);
        for (const { r0, c0, r1, c1, look } of lookSpans) {
            for (let r = r0; r <= r1; r += 1) {
                const from = (r - rowStart) * width - colStart;
                looks.fill(look, from + c0, from + c1 + 1);
            }
        }
        const lookAt = (r: number, c: number) => looks[(r - rowStart) * width + c - colStart];
        // The window's styles come at once. The few cells outside it that paint into it, such as a merge's first cell or
        // one whose text spills in, are asked one by one.
        const stylesIn = (rect: Rect) => conditionalStyles(this.sheetCtx, [rect], undefined, this.sheetCtx.draftRule);
        const styles = stylesIn(window);
        const ruledAt = (r: number, c: number) => checkCF(r, c, covers(window, r, c) ? styles : stylesIn([r, c, r, c]));
        const lookups = {
            sheetCtx: this.sheetCtx,
            sheet,
            renderCtx,
            mergeAt,
            validationAt,
            ruledAt,
            lookSpans,
            lookAt,
        };
        const cellOverflowMap = computeCellOverflowMap(lookups, merges, colStart, colEnd, rowStart, rowEnd);

        const pass: RenderPass = {
            ...lookups,
            offsetLeft,
            offsetTop,
            scrollWidth,
            scrollHeight,
            origin: { x: offsetLeft - scrollWidth, y: offsetTop - scrollHeight },
            drawWidth,
            drawHeight,
            rowStart,
            rowEnd,
            colStart,
            colEnd,
            commentAt,
            cellOverflowMap,
            drawGridLines: this.sheetCtx.showGridLines,
            hexOf: memoize(rgbToHex),
            gridLines: new Path2D(),
        };

        fillCells(pass);
        renderCells(pass);
        renderCtx.lineWidth = 1;
        renderCtx.strokeStyle = canvasColors(this.canvasElement).gridLine;
        renderCtx.stroke(pass.gridLines);
        drawCellBorders(pass);

        // Text that spills past the last column would paint over the gray beyond the grid.
        if (colEnd === lastColumn) {
            renderCtx.clearRect(
                lastColRight - scrollWidth + offsetLeft - 1,
                offsetTop - 1,
                this.sheetCtx.ch_width - this.sheetCtx.visibledatacolumn[colEnd],
                lastRowBottom - scrollHeight,
            );
        }

        drawFilterUI(pass);

        renderCtx.restore();
    }

    public drawFreezeLine({ horizontalTop, verticalLeft }: { horizontalTop?: number; verticalLeft?: number }) {
        const renderCtx = this.canvasElement.getContext('2d');
        if (!renderCtx) return;

        renderCtx.save();
        renderCtx.scale(this.sheetCtx.devicePixelRatio, this.sheetCtx.devicePixelRatio);
        renderCtx.strokeStyle = canvasColors(this.canvasElement).freezeLine;
        renderCtx.lineWidth = 2;

        if (horizontalTop) {
            renderCtx.beginPath();
            renderCtx.moveTo(0, horizontalTop);
            renderCtx.lineTo(this.canvasElement.width, horizontalTop);
            renderCtx.stroke();
            renderCtx.closePath();
        }

        if (verticalLeft) {
            renderCtx.beginPath();
            renderCtx.moveTo(verticalLeft, 0);
            renderCtx.lineTo(verticalLeft, this.canvasElement.height);
            renderCtx.stroke();
            renderCtx.closePath();
        }

        renderCtx.restore();
    }
}
