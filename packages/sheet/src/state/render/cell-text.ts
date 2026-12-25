// Paints the text of one cell on the grid canvas, with its strikethrough and underlines, from the layout
// getCellTextInfo works out: nothing here measures or wraps. The cell painter calls drawCellText for each cell with
// text. cellOverflowRender paints the text of a cell that spills into its empty neighbors, clipped to the cells it
// spills over. textPartsAt is what every pass reads of a cell from the book.

import type { CellAttrs } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../engine/book/handle';
import { shown } from '../../engine/book/handle';
import { withRuleLook } from '../../engine/conditional-format';
import { textColor } from '../../engine/format';
import { cellTextBox } from '../modules/cell-glyph';
import { DEFAULT_TEXT_COLOR } from '../modules/inline-string';
import type { CellTextInfo, CellTextParts, LineSegment } from '../modules/text';
import { getCellTextInfo } from '../modules/text';
import type { PixelRect } from '../types';
import { colEndX, colStartX, rowEndY, rowStartY } from './geometry';
import type { RenderPass } from './types';

// A cell in the look its caller read, the pass's or the sheet's. An empty cell is its look alone, and only a text can
// hold runs or be a number kept as text.
export function textPartsAt(
    sheet: Sheet,
    r: number,
    c: number,
    look: Readonly<CellAttrs>,
): CellTextParts<Readonly<CellAttrs>> {
    const value = sheet.value(r, c);
    if (value === null) return { value, display: '', look };
    const parts: CellTextParts<Readonly<CellAttrs>> = { value, display: shown(value, look), look };
    if (typeof value !== 'string') return parts;
    const content = sheet.content(r, c);
    if (content?.s) parts.runs = content.s;
    if (content?.qp) parts.qp = content.qp;
    return parts;
}

// Text whose ink lies this far inside its clip cannot touch it, antialiasing included.
const INK_MARGIN = 1;

// Paints a cell's text, laid out in `box` and clipped to `clip`. A clip is slow, and most text lies inside its cell and
// needs none.
export function drawCellText(
    pass: RenderPass,
    cell: CellTextParts<Readonly<CellAttrs>>,
    box: PixelRect,
    clip: PixelRect,
    color: string,
) {
    const { renderCtx } = pass;
    const { left, top } = box;
    const textInfo = getCellTextInfo(cell, renderCtx, { cellWidth: box.width, cellHeight: box.height });
    if (!textInfo) return;
    const { ink } = textInfo;
    if (
        ink &&
        left + ink.left >= clip.left + INK_MARGIN &&
        top + ink.top >= clip.top + INK_MARGIN &&
        left + ink.right <= clip.left + clip.width - INK_MARGIN &&
        top + ink.bottom <= clip.top + clip.height - INK_MARGIN
    ) {
        renderCtx.fillStyle = color;
        paintWords(pass, textInfo, left, top);
        return;
    }

    renderCtx.save();
    renderCtx.beginPath();
    renderCtx.rect(clip.left, clip.top, clip.width, clip.height);
    renderCtx.clip();
    renderCtx.fillStyle = color;
    paintWords(pass, textInfo, left, top);
    renderCtx.restore();
}

function paintWords(pass: RenderPass, textInfo: CellTextInfo, left: number, top: number) {
    const { renderCtx, origin } = pass;
    const { values, rotate, type, textLeftAll, textTopAll } = textInfo;
    if (type === 'verticalWrap') {
        renderCtx.textBaseline = 'top';
    } else if (rotate && textLeftAll !== undefined && textTopAll !== undefined) {
        renderCtx.translate(left + textLeftAll, top + textTopAll);
        renderCtx.rotate((-rotate * Math.PI) / 180);
        renderCtx.translate(-(textLeftAll + left), -(top + textTopAll));
        // Wrapped text that turns up lays its lines out from their ends.
        if (type === 'plainWrap' && rotate > 0) renderCtx.textAlign = 'end';
    }

    for (const word of values) {
        const { style } = word;
        if (typeof style === 'string') {
            renderCtx.font = style;
        } else {
            renderCtx.font = style.fontset;
            renderCtx.fillStyle = style.fc;
        }

        renderCtx.fillText(word.content, left + word.left, top + word.top);

        if (word.cancelLine) strokeLine(renderCtx, word.cancelLine, left, top, origin);
        for (const line of word.underLine ?? []) strokeLine(renderCtx, line, left, top, origin);
    }
}

// A line snaps to the sheet's pixel grid, not the canvas's, so it moves with the text when a scroll moves by half a
// pixel.
function strokeLine(
    renderCtx: CanvasRenderingContext2D,
    line: LineSegment,
    left: number,
    top: number,
    origin: RenderPass['origin'],
) {
    const snapX = (x: number) => Math.floor(left + x - origin.x) + origin.x + 0.5;
    const snapY = (y: number) => Math.floor(top + y - origin.y) + origin.y + 0.5;
    renderCtx.beginPath();
    renderCtx.moveTo(snapX(line.startX), snapY(line.startY));
    renderCtx.lineTo(snapX(line.endX), snapY(line.endY));
    renderCtx.lineWidth = Math.floor(line.fs / 9);
    renderCtx.strokeStyle = renderCtx.fillStyle;
    renderCtx.stroke();
}

// `startColumn` and `endColumn` are the first and last columns the text spills over. The text lays out in its own
// cell, as the span was measured for it, and clips to the span's text box, so a centered text keeps its cell's center.
export function cellOverflowRender(pass: RenderPass, r: number, c: number, startColumn: number, endColumn: number) {
    const { sheetCtx, sheet, scrollHeight, scrollWidth, offsetLeft, offsetTop, ruledAt } = pass;
    const startY = rowStartY(sheetCtx.visibledatarow, r, scrollHeight) + offsetTop;
    const endY = rowEndY(sheetCtx.visibledatarow, r, scrollHeight) + offsetTop;
    const textBox = (from: number, to: number) =>
        cellTextBox(
            colStartX(sheetCtx.visibledatacolumn, from, scrollWidth) + offsetLeft,
            startY,
            colEndX(sheetCtx.visibledatacolumn, to, scrollWidth) + offsetLeft,
            endY,
        );
    const parts = textPartsAt(sheet, r, c, withRuleLook(sheet.look(r, c), ruledAt(r, c)));
    const color = pass.hexOf(textColor(parts.look, parts.value) || DEFAULT_TEXT_COLOR);
    drawCellText(pass, parts, textBox(c, c), textBox(startColumn, endColumn), color);
}
