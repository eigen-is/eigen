// The canvas renderer's entry points. The drawing itself lives in the render passes, such as the cells, the grid
// lines and the borders. drawMain runs them over one rect of one pane, and each pane, or part of one, is its own call
// with its own offsets.

import type { CellAttrs, Rect } from '@workspace/lib/sheets/ops';
import { covers, meets } from '@workspace/lib/sheets/rect';
import type { Context } from './context';
import { conditionalStyles } from './modules/condition-format';
import { clearMeasureTextCache, defaultFont } from './modules/text';
import { drawCellBorders } from './render/borders';
import { canvasColors } from './render/colors';
import { drawFilterUI } from './render/filter-ui';
import { mainVisibleRange } from './render/geometry';
import { drawColumnHeader, drawRowHeader } from './render/headers';
import { inViewLookup } from './render/in-view';
import { computeCellOverflowMap, OVERFLOW_REACH_COLUMNS } from './render/overflow';
import { collectVisibleCells, renderCells, renderMergedCells } from './render/phases';
import type { RenderPass } from './render/types';

// The measured-text cache survives the multi-pass draw bursts; 100ms without a
// drawMain call invalidates it.
let renderCacheClearTimeout: ReturnType<typeof setTimeout> | undefined;

export class Canvas {
    private canvasElement: HTMLCanvasElement;

    private sheetCtx: Context;

    public constructor(canvasElement: HTMLCanvasElement, ctx: Context) {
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

        clearTimeout(renderCacheClearTimeout);

        const renderCtx = this.canvasElement.getContext('2d');
        if (!renderCtx) return;

        renderCtx.save();
        renderCtx.scale(this.sheetCtx.devicePixelRatio, this.sheetCtx.devicePixelRatio);

        // Table render area: start/end row/column indices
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

        // Table render area: start/end coordinates
        const lastRowBottom = this.sheetCtx.visibledatarow[rowEnd];
        const lastColRight = this.sheetCtx.visibledatacolumn[colEnd];

        // Initialize table canvas area
        renderCtx.fillStyle = '#ffffff';
        renderCtx.fillRect(offsetLeft - 1, offsetTop - 1, lastColRight - scrollWidth, lastRowBottom - scrollHeight);
        renderCtx.font = defaultFont();
        renderCtx.fillStyle = canvasColors(this.canvasElement).cellText;

        // The records over the window, read once: the text overflow reads merges and rules past its sides too.
        const window: Rect = [rowStart, colStart, rowEnd, colEnd];
        const lastColumn = this.sheetCtx.visibledatacolumn.length - 1;
        const reach: Rect = [
            rowStart,
            Math.max(0, colStart - OVERFLOW_REACH_COLUMNS),
            rowEnd,
            Math.min(lastColumn, colEnd + OVERFLOW_REACH_COLUMNS),
        ];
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
        const lookups = { sheetCtx: this.sheetCtx, sheet, renderCtx, mergeAt, validationAt, lookSpans, lookAt };
        const cellOverflowMap = computeCellOverflowMap(lookups, merges, colStart, colEnd, rowStart, rowEnd);
        // The rules style the window and the cells outside it that paint into it: a merge's first cell, and a cell
        // whose text spills in.
        const styled: Rect[] = [window];
        const outside = (row: number, column: number) => {
            if (!covers(window, row, column)) styled.push([row, column, row, column]);
        };
        for (const merge of merges) if (meets(merge, window)) outside(merge[0], merge[1]);
        for (const [row, sources] of Object.entries(cellOverflowMap)) {
            for (const column of Object.keys(sources ?? {})) outside(Number(row), Number(column));
        }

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
            cfCompute: conditionalStyles(this.sheetCtx, styled),
            commentAt,
            cellOverflowMap,
            drawGridLines: this.sheetCtx.showGridLines,
            gridLines: new Path2D(),
        };

        const cells = collectVisibleCells(pass);
        const mergedCells = renderCells(pass, cells);
        renderMergedCells(pass, mergedCells);
        renderCtx.lineWidth = 1;
        renderCtx.strokeStyle = canvasColors(this.canvasElement).gridLine;
        renderCtx.stroke(pass.gridLines);
        drawCellBorders(pass);

        // Clear right gray area when last column is rendered to prevent overflow
        if (colEnd === this.sheetCtx.visibledatacolumn.length - 1) {
            renderCtx.clearRect(
                lastColRight - scrollWidth + offsetLeft - 1,
                offsetTop - 1,
                this.sheetCtx.ch_width - this.sheetCtx.visibledatacolumn[colEnd],
                lastRowBottom - scrollHeight,
            );
        }

        drawFilterUI(pass);

        renderCtx.restore();

        renderCacheClearTimeout = setTimeout(() => {
            clearMeasureTextCache();
        }, 100);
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
