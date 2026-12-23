// One frame of the sheet canvas: the panes of cells, the row and column headers and the freeze lines, painted in one
// order. drawFrame paints a frame whole, as after a resize or a new column width. patchFrame keeps the pixels of the
// frame before, moved where a pane scrolled, and repaints the rest: what came into view, with a thin band at the pane's
// ends, and the rows an edit changed. Both give the same picture: every painter places the sheet by a plain offset,
// each pane of cells is clipped to its own rect, and a part is painted on a spare canvas, where no clip cuts it.

import { SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import type { Rect } from '@workspace/lib/sheets/ops';
import { Canvas } from '../canvas';
import { askRules } from '../modules/condition-format';
import type { Freeze } from '../types';
import type { ChangedCells } from '../view';
import { canvasColors } from './colors';
import { mainVisibleRange } from './geometry';
import { paintedFrom } from './overflow';
import { changedRows, staleRows } from './stale-rows';
import type { Painted } from './types';

export type ScrollPos = { scrollLeft: number; scrollTop: number };

// A rect on the canvas, end exclusive. A layer's boxes are in CSS pixels; what a patch moves and repaints
// is in device pixels, so it lands on whole pixels.
export type Box = { x0: number; y0: number; x1: number; y1: number };

// One painter call over `box`, showing the sheet from `left` and `top`. `paint` is where its pixels land, since the
// painters draw one pixel above and left of `box` and a header stops one pixel short of the cells.
type Layer = {
    kind: 'cells' | 'columnHeader' | 'rowHeader';
    box: Box;
    paint: Box;
    left: number;
    top: number;
    followsX: boolean;
    followsY: boolean;
};

// What a patch does to the frame: the pixels to copy, each from `shiftX`, `shiftY` device pixels away,
// then the boxes to repaint.
type Patch = { copies: { box: Box; shiftX: number; shiftY: number }[]; stale: Box[] };

// A painter draws a pane's first and last line a little differently, so a scroll moves only the pixels this far inside
// its ends and repaints the rest. In CSS pixels.
const EDGE = 4;

// A repaint draws this far past its box, so a cell whose border or fill reaches in is drawn too; a column letter such
// as XFD can be wider than its column, so the headers reach further. In CSS pixels.
const MARGIN = 8;
const HEADER_MARGIN = 32;

// How far a row's thickest border reaches into the rows beside it, in CSS pixels.
const BORDER_REACH = 2;

export function drawFrame(canvas: HTMLCanvasElement, ctx: Painted, scroll: ScrollPos, freeze: Freeze | undefined) {
    const renderCtx = canvas.getContext('2d');
    if (!renderCtx) return;
    const painter = new Canvas(canvas, ctx);
    renderCtx.clearRect(0, 0, canvas.width, canvas.height);
    for (const layer of frameLayers(ctx, scroll, freeze)) {
        paintLayer(painter, renderCtx, ctx, layer, layer.box);
    }
    drawFreezeLines(painter, freeze);
}

// Turns the frame drawn at `from`, before the cells in `changed` did, into the one at `to`. Returns false when the
// frame must be drawn whole instead. What to repaint is painted on `spare` first.
export function patchFrame(
    canvas: HTMLCanvasElement,
    spare: HTMLCanvasElement,
    ctx: Painted,
    freeze: Freeze | undefined,
    from: ScrollPos,
    to: ScrollPos,
    changed: ChangedCells,
): boolean {
    const renderCtx = canvas.getContext('2d');
    const patch = planPatch(ctx, freeze, from, to, changed, canvas.width, canvas.height);
    const spareCtx = spare.getContext('2d');
    if (!renderCtx || !spareCtx || !patch) return false;
    for (const { box, shiftX, shiftY } of patch.copies) {
        copyBox(renderCtx, canvas, box, shiftX, shiftY);
    }
    if (spare.width !== canvas.width || spare.height !== canvas.height) {
        spare.width = canvas.width;
        spare.height = canvas.height;
    }
    // The painters read the theme off the canvas they draw on, once per draw, and the spare one has no styles.
    canvasColors(canvas);
    const painter = new Canvas(spare, ctx);
    const layers = frameLayers(ctx, to, freeze);
    for (const box of patch.stale) {
        repaint(painter, spareCtx, ctx, freeze, layers, box);
        copyBox(renderCtx, spare, box, 0, 0);
    }
    // A formula rule reads any cell, so the answers the view shows are asked again though most of it is not painted.
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (sheet && changed.length > 0) {
        for (const { kind, box, left, top } of layers) {
            if (kind !== 'cells') continue;
            const rows = mainVisibleRange(ctx.visibledatarow, top, box.y1 - box.y0);
            const columns = mainVisibleRange(ctx.visibledatacolumn, left, box.x1 - box.x0);
            const window: Rect = [rows.start, columns.start, rows.end, columns.end];
            const lastColumn = ctx.visibledatacolumn.length - 1;
            for (const rect of paintedFrom(sheet, window, lastColumn)) askRules(ctx, rect);
        }
    }
    return true;
}

// The copies and repaints that patch a canvas of `width` by `height` device pixels, or undefined when the frame must be
// drawn whole: the scroll moved by part of a device pixel or by more than half the canvas, or the change takes most of
// the rows in view.
export function planPatch(
    ctx: Painted,
    freeze: Freeze | undefined,
    from: ScrollPos,
    to: ScrollPos,
    changed: ChangedCells,
    width: number,
    height: number,
): Patch | undefined {
    const dpr = ctx.devicePixelRatio;
    // A rule in a draft may count what changed. At a broken pixel ratio lines lie between two pixels, and the browser
    // shades those in a small draw unlike in a whole one.
    if (changed.length > 0 && (ctx.draftRule || !isWholePixel(dpr))) return undefined;
    const dx = (to.scrollLeft - from.scrollLeft) * dpr;
    const dy = (to.scrollTop - from.scrollTop) * dpr;
    if (!isWholePixel(dx) || !isWholePixel(dy)) return undefined;
    if (Math.abs(dx) > width / 2 || Math.abs(dy) > height / 2) return undefined;

    const bounds = { x0: 0, y0: 0, x1: width, y1: height };
    const edge = Math.ceil(EDGE * dpr);
    const patch: Patch = { copies: [], stale: [] };
    const layers = frameLayers(ctx, to, freeze);
    for (const layer of layers) {
        const shiftX = layer.followsX ? Math.round(dx) : 0;
        const shiftY = layer.followsY ? Math.round(dy) : 0;
        if (shiftX === 0 && shiftY === 0) continue;
        const area = intersect(coveredPixels(layer.paint, dpr), bounds);
        if (!area) continue;
        // A pixel shared with a neighboring layer, at a fractional pixel ratio, is repainted, never copied:
        // two layers would each copy it. Only the ends across the scroll look different from the pane's middle.
        const whole = intersect(wholePixels(layer.paint, dpr), bounds);
        const inside = whole && shrink(whole, shiftX ? edge : 0, shiftY ? edge : 0, bounds);
        // The canvas's last line of pixels lacks the faint edge of a letter that lies just past it, so it is not moved in.
        const [endX, endY] = [shiftX ? 1 : 0, shiftY ? 1 : 0];
        const source = inside && intersect(inside, { x0: endX, y0: endY, x1: width - endX, y1: height - endY });
        const kept = source && intersect(inside, translate(source, -shiftX, -shiftY));
        if (kept) patch.copies.push({ box: kept, shiftX, shiftY });
        for (const box of subtract(area, kept)) join(patch.stale, box);
    }

    const rows = changedRows(ctx, changed);
    let drawn = 0;
    // A row header stands beside each band of panes, frozen or not, so a row's box runs from there over all of them.
    for (const { kind, box, paint, top } of layers) {
        if (kind !== 'rowHeader') continue;
        const y = (sheetY: number) => Math.min(Math.max(paint.y0 + sheetY - top, paint.y0), paint.y1);
        for (const [first, last] of staleRows(ctx, rows, top, box.y1 - box.y0)) {
            const y0 = y((ctx.visibledatarow[first - 1] ?? 0) - BORDER_REACH);
            const y1 = y((ctx.visibledatarow[last] ?? Infinity) + BORDER_REACH);
            const row = intersect(coveredPixels({ x0: paint.x1, y0, x1: width / dpr, y1 }, dpr), bounds);
            if (!row) continue;
            join(patch.stale, row);
            drawn += row.y1 - row.y0 + 2 * MARGIN * dpr;
        }
    }
    return drawn > height / 2 ? undefined : patch;
}

// The frame's painter calls in paint order: the panes of cells, main first, then the column and row headers.
function frameLayers(ctx: Painted, scroll: ScrollPos, freeze: Freeze | undefined): Layer[] {
    const rows = freeze?.rows;
    const cols = freeze?.columns;
    const [width, height] = ctx.tableContentSize;
    const { frozenWidth, frozenHeight } = frozenSize(freeze);

    const colBands = [
        {
            at: SHEET_ROW_HEADER_WIDTH + frozenWidth,
            size: width,
            sheet: scroll.scrollLeft + frozenWidth,
            follows: true,
        },
    ];
    if (cols) colBands.push({ at: SHEET_ROW_HEADER_WIDTH, size: cols.pos, sheet: 0, follows: false });
    const rowBands = [
        {
            at: SHEET_COLUMN_HEADER_HEIGHT + frozenHeight,
            size: height,
            sheet: scroll.scrollTop + frozenHeight,
            follows: true,
        },
    ];
    if (rows) rowBands.push({ at: SHEET_COLUMN_HEADER_HEIGHT, size: rows.pos, sheet: 0, follows: false });

    const layers: Layer[] = [];
    for (const col of colBands) {
        for (const row of rowBands) {
            const box = { x0: col.at, y0: row.at, x1: col.at + col.size, y1: row.at + row.size };
            layers.push({
                kind: 'cells',
                box,
                paint: translate(box, -1, -1),
                left: col.sheet,
                top: row.sheet,
                followsX: col.follows,
                followsY: row.follows,
            });
        }
    }
    for (const col of colBands) {
        layers.push({
            kind: 'columnHeader',
            box: { x0: col.at, y0: 0, x1: col.at + col.size, y1: SHEET_COLUMN_HEADER_HEIGHT },
            paint: { x0: col.at - 1, y0: 0, x1: col.at + col.size - 1, y1: SHEET_COLUMN_HEADER_HEIGHT - 1 },
            left: col.sheet,
            top: 0,
            followsX: col.follows,
            followsY: false,
        });
    }
    for (const row of rowBands) {
        layers.push({
            kind: 'rowHeader',
            box: { x0: 0, y0: row.at, x1: SHEET_ROW_HEADER_WIDTH, y1: row.at + row.size },
            paint: { x0: 0, y0: row.at - 1, x1: SHEET_ROW_HEADER_WIDTH - 1, y1: row.at + row.size - 1 },
            left: 0,
            top: row.sheet,
            followsX: false,
            followsY: row.follows,
        });
    }
    return layers;
}

// How far the frozen columns and rows reach on the canvas past the headers.
function frozenSize(freeze: Freeze | undefined) {
    const rows = freeze?.rows;
    const cols = freeze?.columns;
    return { frozenWidth: cols?.pos ?? 0, frozenHeight: rows?.pos ?? 0 };
}

// Paints the part of a layer that falls in `part`, a box inside the layer's own, in CSS pixels.
function paintLayer(painter: Canvas, renderCtx: CanvasRenderingContext2D, ctx: Painted, layer: Layer, part: Box) {
    const { box, paint } = layer;
    const left = layer.left + part.x0 - box.x0;
    const top = layer.top + part.y0 - box.y0;
    const width = part.x1 - part.x0;
    const height = part.y1 - part.y0;
    if (layer.kind === 'columnHeader') {
        painter.drawColumnHeader(left, width, part.x0);
        return;
    }
    if (layer.kind === 'rowHeader') {
        painter.drawRowHeader(top, height, part.y0);
        return;
    }
    // A pane keeps its paint inside its own box, so the text or merge of a frozen pane stops at the freeze line.
    const dpr = ctx.devicePixelRatio;
    renderCtx.save();
    renderCtx.beginPath();
    renderCtx.rect(paint.x0 * dpr, paint.y0 * dpr, (paint.x1 - paint.x0) * dpr, (paint.y1 - paint.y0) * dpr);
    renderCtx.clip();
    painter.drawMain({
        scrollWidth: left,
        scrollHeight: top,
        drawWidth: width,
        drawHeight: height,
        offsetLeft: part.x0,
        offsetTop: part.y0,
    });
    renderCtx.restore();
}

function drawFreezeLines(painter: Canvas, freeze: Freeze | undefined) {
    if (!freeze?.rows && !freeze?.columns) return;
    const { frozenWidth, frozenHeight } = frozenSize(freeze);
    painter.drawFreezeLine({
        horizontalTop: freeze.rows ? frozenHeight + SHEET_COLUMN_HEADER_HEIGHT - 2 : undefined,
        verticalLeft: freeze.columns ? frozenWidth + SHEET_ROW_HEADER_WIDTH - 2 : undefined,
    });
}

// Copies the pixels of `source` that lie `shift` away into `box`, all in device pixels. 'copy' writes
// transparent pixels too, such as the cleared space past the last column.
function copyBox(
    renderCtx: CanvasRenderingContext2D,
    source: HTMLCanvasElement,
    box: Box,
    shiftX: number,
    shiftY: number,
) {
    const w = box.x1 - box.x0;
    const h = box.y1 - box.y0;
    renderCtx.save();
    renderCtx.beginPath();
    renderCtx.rect(box.x0, box.y0, w, h);
    renderCtx.clip();
    renderCtx.globalCompositeOperation = 'copy';
    renderCtx.drawImage(source, box.x0 + shiftX, box.y0 + shiftY, w, h, box.x0, box.y0, w, h);
    renderCtx.restore();
}

// Paints `box`, in device pixels, as drawFrame would. Each layer is drawn a margin past the box, so what it draws
// differently at the ends of a partial paint falls outside it. Nothing is clipped to the box: the browser shades a line
// or a letter that a clip cuts in another way, and a line along the clip's edge even lands a little outside it.
function repaint(
    painter: Canvas,
    renderCtx: CanvasRenderingContext2D,
    ctx: Painted,
    freeze: Freeze | undefined,
    layers: Layer[],
    box: Box,
) {
    const dpr = ctx.devicePixelRatio;
    const reach = (margin: number) => ({
        x0: box.x0 / dpr - margin,
        y0: box.y0 / dpr - margin,
        x1: box.x1 / dpr + margin,
        y1: box.y1 / dpr + margin,
    });
    renderCtx.clearRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
    for (const layer of layers) {
        const part = intersect(layer.box, reach(layer.kind === 'columnHeader' ? HEADER_MARGIN : MARGIN));
        if (part) paintLayer(painter, renderCtx, ctx, layer, part);
    }
    drawFreezeLines(painter, freeze);
}

function isWholePixel(n: number) {
    return Math.abs(n - Math.round(n)) < 1e-3;
}

// The device pixels a CSS box touches, and those it covers whole. They differ only at a fractional pixel
// ratio, where two boxes that meet share a pixel.
function coveredPixels(box: Box, dpr: number): Box {
    return {
        x0: Math.floor(box.x0 * dpr),
        y0: Math.floor(box.y0 * dpr),
        x1: Math.ceil(box.x1 * dpr),
        y1: Math.ceil(box.y1 * dpr),
    };
}

function wholePixels(box: Box, dpr: number): Box {
    return {
        x0: Math.ceil(box.x0 * dpr),
        y0: Math.ceil(box.y0 * dpr),
        x1: Math.floor(box.x1 * dpr),
        y1: Math.floor(box.y1 * dpr),
    };
}

function intersect(a: Box, b: Box): Box | undefined {
    const box = {
        x0: Math.max(a.x0, b.x0),
        y0: Math.max(a.y0, b.y0),
        x1: Math.min(a.x1, b.x1),
        y1: Math.min(a.y1, b.y1),
    };
    return box.x0 < box.x1 && box.y0 < box.y1 ? box : undefined;
}

// Adds a box, as one with a box it lies against along a whole side, such as a header's strip beside the cells': each
// box costs a paint of its margin and a copy. Two panes that share a line of pixels list it twice, which is one too.
function join(boxes: Box[], box: Box) {
    const at = boxes.findIndex(
        (other) =>
            (other.y0 === box.y0 && other.y1 === box.y1 && other.x0 <= box.x1 && box.x0 <= other.x1) ||
            (other.x0 === box.x0 && other.x1 === box.x1 && other.y0 <= box.y1 && box.y0 <= other.y1),
    );
    if (at < 0) {
        boxes.push(box);
        return;
    }
    const [other] = boxes.splice(at, 1);
    join(boxes, {
        x0: Math.min(other.x0, box.x0),
        y0: Math.min(other.y0, box.y0),
        x1: Math.max(other.x1, box.x1),
        y1: Math.max(other.y1, box.y1),
    });
}

function translate(box: Box, x: number, y: number): Box {
    return { x0: box.x0 + x, y0: box.y0 + y, x1: box.x1 + x, y1: box.y1 + y };
}

// Shrinks a box by `byX` at its left and right and `byY` at its top and bottom, except on a side that lies
// on the canvas edge: a pane runs on past it, so its pixels there are like those in its middle.
function shrink(box: Box, byX: number, byY: number, bounds: Box): Box | undefined {
    return intersect(
        {
            x0: box.x0 <= bounds.x0 ? box.x0 : box.x0 + byX,
            y0: box.y0 <= bounds.y0 ? box.y0 : box.y0 + byY,
            x1: box.x1 >= bounds.x1 ? box.x1 : box.x1 - byX,
            y1: box.y1 >= bounds.y1 ? box.y1 : box.y1 - byY,
        },
        bounds,
    );
}

// The parts of `outer` that `hole` leaves, as up to four boxes: above, below, left and right of it.
function subtract(outer: Box, hole: Box | undefined): Box[] {
    if (!hole) return [outer];
    const parts = [
        { x0: outer.x0, y0: outer.y0, x1: outer.x1, y1: hole.y0 },
        { x0: outer.x0, y0: hole.y1, x1: outer.x1, y1: outer.y1 },
        { x0: outer.x0, y0: hole.y0, x1: hole.x0, y1: hole.y1 },
        { x0: hole.x1, y0: hole.y0, x1: outer.x1, y1: hole.y1 },
    ];
    return parts.filter((part) => part.x0 < part.x1 && part.y0 < part.y1);
}
