// The types the canvas painter's passes share: the pass itself, which drawMain builds once per pane, the
// cells it collects, what it reads of a cell, and the map of text that spills into empty neighbours.

import type { CellAttrs, Rect, Run } from '@workspace/lib/sheets/ops';
import type { Literal, Sheet } from '../../engine/book/handle';
import type { ComputeMap } from '../../engine/conditional-format';
import type { Context } from '../context';
import type { DataValidationRule } from '../types';

// Overflow map: per-row map of cell-column → the source-cell that overflows
// into this column (text wraps across adjacent empty cells).
export type CellOverflowItem = { r: number; stc: number; edc: number };
export type CellOverflowMap = Record<number, Record<number, CellOverflowItem> | undefined>;

// What the painter reads of a cell: its value, the text it shows, its look, a rich cell's runs and the mark of a
// number kept as text. The text layout takes it whole.
export type PaintedCell = {
    value: Literal | null;
    display: string;
    look: Readonly<CellAttrs>;
    runs?: readonly Run[];
    qp?: 1;
};

// A visible cell scheduled for rendering. Merged cells accumulate the extent
// of their spanned rows/columns onto their first-seen item before the merge
// reprocess pass re-renders them full-size.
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
    validationAt: (r: number, c: number) => DataValidationRule | undefined;
    commentAt: (r: number, c: number) => string | undefined;
    cellOverflowMap: CellOverflowMap;
    drawGridLines: boolean;
    // The cells add their grid lines here, and drawMain strokes them all at once. That saves thousands of
    // strokes per draw, and a corner where two lines cross is blended once, not twice.
    gridLines: Path2D;
};
