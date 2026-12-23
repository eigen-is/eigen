// The types the canvas painter's passes share: the Context fields it paints from, the pass itself, which drawMain
// builds once per pane, the cells it collects, and the map of text that spills into empty neighbors. The painter takes
// no other field, so one it reads is on a list here: a new value of a field of the first draws the grid whole, while
// what changed in the cells and in the rule answers comes with each version, as rectangles.

import type { CellAttrs, Rect } from '@workspace/lib/sheets/ops';
import type { LookSpan } from '../../engine/book/bands';
import type { Sheet } from '../../engine/book/handle';
import type { CellFormatStyle } from '../../engine/conditional-format';
import type { Context } from '../context';
import type { DataValidationRule } from '../types';

export const WHOLE_KEYS = [
    'currentSheetId',
    'visibledatarow',
    'visibledatacolumn',
    'ch_width',
    'devicePixelRatio',
    'tableContentSize',
    'showGridLines',
    'draftRule',
    'filterOptions',
    'filterButtonHover',
    'commentCards',
] as const satisfies readonly (keyof Context)[];

export type Painted = Pick<Context, (typeof WHOLE_KEYS)[number] | 'book' | 'rules'>;

// The texts that spill, by row, each with its source column and the first and last column it covers, from left to right
// by source. A row with none has no entry.
export type CellOverflowItem = { source: number; stc: number; edc: number };
export type CellOverflowMap = Record<number, readonly CellOverflowItem[] | undefined>;

export type RenderPass = {
    sheetCtx: Painted;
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
    // The looks of the view: the spans that tile it, read once a pass, which the borders walk, and a cell's look in
    // view laid out from them.
    lookSpans: readonly LookSpan<Readonly<CellAttrs>>[];
    lookAt: (r: number, c: number) => Readonly<CellAttrs>;
    // What lies over a cell, each read once per pass over the rectangle in view: the merge, the validation rule, and
    // the first comment's id.
    mergeAt: (r: number, c: number) => Rect | undefined;
    validationAt: (r: number, c: number) => DataValidationRule | undefined;
    commentAt: (r: number, c: number) => string | undefined;
    // What the conditional formats give a cell, one outside the view too.
    ruledAt: (r: number, c: number) => Readonly<CellFormatStyle> | undefined;
    cellOverflowMap: CellOverflowMap;
    drawGridLines: boolean;
    // rgbToHex, which reads each color once a pass, as cells share their colors.
    hexOf: (color: string) => string;
    // The cells add their grid lines here, and drawMain strokes them all at once. That saves thousands of
    // strokes per draw, and a corner where two lines cross is blended once, not twice.
    gridLines: Path2D;
};
