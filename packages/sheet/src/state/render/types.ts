// The types the canvas painter's passes share: the pass itself, which drawMain builds once per pane, the cells it
// collects, and the map of text that spills into empty neighbors.

import type { CellAttrs, Rect } from '@workspace/lib/sheets/ops';
import type { LookSpan } from '../../engine/book/bands';
import type { Sheet } from '../../engine/book/handle';
import type { ComputeMap } from '../../engine/conditional-format';
import type { Context } from '../context';
import type { DataValidationRule } from '../types';

// Overflow map: per-row map of cell-column → the source-cell that overflows
// into this column (text wraps across adjacent empty cells).
export type CellOverflowItem = { r: number; stc: number; edc: number };
export type CellOverflowMap = Record<number, Record<number, CellOverflowItem> | undefined>;

// A visible cell to render. The first-seen cell of a merge carries the merge's extent on screen, and the merge pass
// renders it over that extent.
export type CellRenderItem = {
    r: number;
    c: number;
    startX: number;
    startY: number;
    endY: number;
    endX: number;
    merge?: Rect;
};

// Everything one drawMain pass shares with the per-cell render calls. Built
// once at the top of drawMain; freeze regions each get their own pass.
export type RenderPass = {
    sheetCtx: Context;
    // The book's current sheet, which every cell read goes through.
    sheet: Sheet;
    renderCtx: CanvasRenderingContext2D;
    offsetLeft: number;
    offsetTop: number;
    scrollWidth: number;
    scrollHeight: number;
    // Where the sheet's top-left corner falls on the canvas.
    origin: { x: number; y: number };
    drawWidth: number;
    drawHeight: number;
    rowStart: number;
    rowEnd: number;
    colStart: number;
    colEnd: number;
    cfCompute: ComputeMap | null;
    // What lies over a cell, each read once per pass over the rectangle in view (inViewLookup): the merge, the
    // validation rule, and the first comment's id.
    mergeAt: (r: number, c: number) => Rect | undefined;
    // The looks of the view: the spans that tile it, read once a pass, which the borders walk, and a cell's look in
    // view laid out from them.
    lookSpans: readonly LookSpan<Readonly<CellAttrs>>[];
    lookAt: (r: number, c: number) => Readonly<CellAttrs>;
    validationAt: (r: number, c: number) => DataValidationRule | undefined;
    commentAt: (r: number, c: number) => string | undefined;
    cellOverflowMap: CellOverflowMap;
    drawGridLines: boolean;
    // The cells add their grid lines here, and drawMain strokes them all at once. That saves thousands of
    // strokes per draw, and a corner where two lines cross is blended once, not twice.
    gridLines: Path2D;
};
