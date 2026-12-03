// Paints the text of one cell on the grid canvas, with its strikethrough and underlines, from a layout getCellTextInfo
// worked out before: nothing here measures or wraps. The cell painter calls it for each cell. cellOverflowRender paints
// the text of a cell that spills into its empty neighbors, clipped to the cells it spills over. textPartsAt is what
// every pass reads of a cell from the book.

import type { CellAttrs } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../engine/book/handle';
import { shown } from '../../engine/book/handle';
import { cellTextBox } from '../modules/cell-glyph';
import { checkCF } from '../modules/condition-format';
import { getFontSet } from '../modules/fonts';
import { DEFAULT_TEXT_COLOR } from '../modules/inline-string';
import type { CellTextInfo, CellTextParts } from '../modules/text';
import { getCellTextInfo } from '../modules/text';
import { rgbToHex } from '../utils';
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

// `origin` is where the sheet's top-left corner falls on the canvas. The strikethrough and underline snap to
// the sheet's pixel grid, not the canvas's, so they move with the text when a scroll moves by half a pixel.
export function cellTextRender(
    textInfo: CellTextInfo | null | undefined,
    renderCtx: CanvasRenderingContext2D,
    option: { pos_x: number; pos_y: number; origin: { x: number; y: number } },
) {
    if (!textInfo) {
        return;
    }
    const { values, rotate, type, textLeftAll, textTopAll } = textInfo;
    const { pos_x, pos_y, origin } = option;
    const snapX = (x: number) => Math.floor(x - origin.x) + origin.x;
    const snapY = (y: number) => Math.floor(y - origin.y) + origin.y;
    const rotated =
        rotate !== undefined &&
        rotate !== 0 &&
        type !== 'verticalWrap' &&
        textLeftAll !== undefined &&
        textTopAll !== undefined;
    if (rotated) {
        renderCtx.save();
        renderCtx.translate(pos_x + textLeftAll, pos_y + textTopAll);
        renderCtx.rotate((-rotate * Math.PI) / 180);
        renderCtx.translate(-(textLeftAll + pos_x), -(pos_y + textTopAll));
    }

    for (const word of values) {
        const { style } = word;
        if (typeof style === 'string') {
            renderCtx.font = style;
        } else if (word.inline === true) {
            renderCtx.font = style.fontset;
            renderCtx.fillStyle = style.fc;
        }

        renderCtx.fillText(word.content, pos_x + word.left, pos_y + word.top);

        for (const line of [word.cancelLine ?? [], word.underLine ?? []].flat()) {
            renderCtx.beginPath();
            renderCtx.moveTo(snapX(pos_x + line.startX) + 0.5, snapY(pos_y + line.startY) + 0.5);
            renderCtx.lineTo(snapX(pos_x + line.endX) + 0.5, snapY(pos_y + line.endY) + 0.5);
            renderCtx.lineWidth = Math.floor(line.fs / 9);
            renderCtx.strokeStyle = renderCtx.fillStyle;
            renderCtx.stroke();
            renderCtx.closePath();
        }
    }
    if (rotated) {
        renderCtx.restore();
    }
}

// `startColumn` and `endColumn` are the first and last columns the text spills over. The text lays out in its own
// cell, as the span was measured for it, and clips to the span's text box, so a centred text keeps its cell's centre.
export function cellOverflowRender(pass: RenderPass, r: number, c: number, startColumn: number, endColumn: number) {
    const { sheetCtx, sheet, renderCtx, scrollHeight, scrollWidth, offsetLeft, offsetTop, cfCompute } = pass;
    const startY = rowStartY(sheetCtx.visibledatarow, r, scrollHeight) + offsetTop;
    const endY = rowEndY(sheetCtx.visibledatarow, r, scrollHeight) + offsetTop;
    const textBox = (from: number, to: number) =>
        cellTextBox(
            colStartX(sheetCtx.visibledatacolumn, from, scrollWidth) + offsetLeft,
            startY,
            colEndX(sheetCtx.visibledatacolumn, to, scrollWidth) + offsetLeft,
            endY,
        );
    const span = textBox(startColumn, endColumn);
    const { left: pos_x, top: pos_y, width: cellWidth, height: cellHeight } = textBox(c, c);

    const parts = textPartsAt(sheet, r, c, sheet.look(r, c));
    renderCtx.font = getFontSet(parts.look);

    renderCtx.save();
    renderCtx.beginPath();
    renderCtx.rect(span.left, span.top, span.width, span.height);
    renderCtx.clip();

    const textInfo = getCellTextInfo(parts, renderCtx, { cellWidth, cellHeight });

    const checksCF = checkCF(r, c, cfCompute);

    renderCtx.fillStyle = rgbToHex(parts.look.fc || DEFAULT_TEXT_COLOR);

    if (checksCF?.textColor) {
        renderCtx.fillStyle = checksCF.textColor;
    }

    cellTextRender(textInfo, renderCtx, { pos_x, pos_y, origin: pass.origin });

    renderCtx.restore();
}
