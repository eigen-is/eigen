// Draws one cell on the grid canvas, over its fill: its corner marks, such as a comment's, a tick box or a list
// chevron, a data bar, its text or the pills of its list, and its grid lines. The grid's paint phases call cellRender
// for a cell that shows a value and nullCellRender for one that shows none, once for each cell in view and once for a
// merge as a whole. The text layout is getCellTextInfo's.

import { CELL_INDICATOR_SIZE, commentIndicatorColor, INDICATOR_RED } from '@workspace/lib/constants/comment-indicator';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { withRuleLook } from '../../engine/conditional-format';
import type { CellGlyphRect } from '../modules/cell-glyph';
import { cellTextBox, checkboxRect, dropdownChevronRect } from '../modules/cell-glyph';
import { checkCF } from '../modules/condition-format';
import { cellPassesRule, cellPills, isCheckboxChecked } from '../modules/data-validation';
import { DEFAULT_TEXT_COLOR } from '../modules/inline-string';
import type { CellTextParts } from '../modules/text';
import type { PixelRect } from '../types';
import { cellOverflowRender, drawCellText } from './cell-text';
import { drawDataBar } from './data-bar';
import { HALF_PIXEL } from './geometry';
import { overflowAt } from './overflow';
import { drawPills } from './pills';
import type { RenderPass } from './types';

// Gray rather than black, the way Google draws the box, and fixed, as the grid is paper and doesn't re-theme.
const CHECKBOX_STROKE = '#5f6368';

const FORCED_STRING_INDICATOR_COLOR = '#487f1e';

// How far a data bar stays from the sides of its cell.
const BAR_PADDING = 2;

// What Excel paints a number whose format says [Red].
const NUMBER_FORMAT_RED = '#ff0000';

export function nullCellRender(
    pass: RenderPass,
    r: number,
    c: number,
    startY: number,
    startX: number,
    endY: number,
    endX: number,
    look: Readonly<CellAttrs>,
) {
    const { renderCtx, offsetLeft, offsetTop, validationAt, cellOverflowMap, colEnd, drawGridLines } = pass;
    const rule = validationAt(r, c);
    const cardId = pass.commentAt(r, c);
    if (cardId) drawCommentIndicator(pass, cardId, cellBox(pass, startY, startX, endY, endX));

    if (rule) {
        const box = cellTextBox(startX + offsetLeft, startY + offsetTop, endX + offsetLeft, endY + offsetTop);
        const outer = cellBox(pass, startY, startX, endY, endX);
        // An empty cell in a tick-box range shows an unchecked box, so the range reads as one column.
        if (rule.type === 'tickBox') {
            drawTickBox(renderCtx, outer, checkboxRect(box, look), false);
        } else if (rule.type === 'list') {
            renderDropdownChevron(pass, look, outer, box);
        }
    }

    const overflow = overflowAt(cellOverflowMap, r, c, colEnd);
    if (overflow?.last) cellOverflowRender(pass, r, overflow.source, overflow.stc, overflow.edc);

    // Text spilling across this cell hides its right grid line.
    if (drawGridLines) {
        addGridLines(pass, startY, startX, endY, endX, !overflow || overflow.last);
    }
}

export function cellRender(
    pass: RenderPass,
    r: number,
    c: number,
    startY: number,
    startX: number,
    endY: number,
    endX: number,
    cell: CellTextParts<Readonly<CellAttrs>>,
) {
    const {
        sheetCtx,
        renderCtx,
        cfCompute,
        offsetLeft,
        offsetTop,
        validationAt,
        cellOverflowMap,
        colEnd,
        drawGridLines,
    } = pass;
    const { value, display, look } = cell;
    const rule = validationAt(r, c);
    const box = cellTextBox(startX + offsetLeft, startY + offsetTop, endX + offsetLeft, endY + offsetTop);

    const ruled = checkCF(r, c, cfCompute);
    const shown = withRuleLook(look, ruled);

    const outer = cellBox(pass, startY, startX, endY, endX);
    const invalid = rule != null && !cellPassesRule(sheetCtx, rule, pass.sheet.scalar(r, c), display);
    if (invalid) drawCellIndicator(renderCtx, 'left', outer, INDICATOR_RED);

    const cardId = pass.commentAt(r, c);
    if (cardId) drawCommentIndicator(pass, cardId, outer);

    // A number stored as text, which still reads as a number, is marked in the cell's corner.
    if (cell.qp && !Number.isNaN(Number(value))) {
        drawCellIndicator(renderCtx, 'left', outer, FORCED_STRING_INDICATOR_COLOR);
    }

    let drawRightGridLine = true;
    const overflow = overflowAt(cellOverflowMap, r, c, colEnd);

    // Only a spilling source has a value inside its own span.
    if (overflow) {
        if (overflow.last) cellOverflowRender(pass, r, overflow.source, overflow.stc, overflow.edc);
        else drawRightGridLine = false;
    }
    // A tick box stands in for a value its rule names. Any other value fails the rule and is painted as text.
    else if (rule?.type === 'tickBox' && !invalid) {
        drawTickBox(renderCtx, outer, checkboxRect(box, look), isCheckboxChecked(rule, display));
    } else {
        const pills = rule ? cellPills(sheetCtx, rule, display) : [];
        if (pills.length > 0) {
            drawPills(renderCtx, pills, look, box);
        } else {
            if (ruled?.dataBar?.valueLen) {
                drawDataBar(
                    renderCtx,
                    ruled.dataBar,
                    box.left + BAR_PADDING,
                    startY + offsetTop + BAR_PADDING,
                    box.width - BAR_PADDING * 2,
                    box.height - BAR_PADDING * 2,
                );
            }

            // A [Red] number format colors a negative number.
            const red = typeof value === 'number' && value < 0 && look.fa?.includes('[Red]');
            const color = red ? NUMBER_FORMAT_RED : pass.hexOf(shown.fc || DEFAULT_TEXT_COLOR);
            drawCellText(pass, shown === look ? cell : { ...cell, look: shown }, box, box, color);
        }
    }

    if (rule?.type === 'list') {
        renderDropdownChevron(pass, look, outer, box);
    }

    if (drawGridLines) {
        addGridLines(pass, startY, startX, endY, endX, drawRightGridLine);
    }
}

// The pixels a cell has for itself, its grid lines included, which are the ones its fill covers.
function cellBox(pass: RenderPass, startY: number, startX: number, endY: number, endX: number): PixelRect {
    return {
        left: startX + pass.offsetLeft - 1,
        top: startY + pass.offsetTop,
        width: endX - startX,
        height: endY - startY - 1,
    };
}

// Paints a mark, cut at the edges of a cell too small for it: every fill is under it, so nothing else would cut it off.
// A clip is slow, so a mark that fits gets none.
function paintInside(renderCtx: CanvasRenderingContext2D, cell: PixelRect, mark: CellGlyphRect, paint: () => void) {
    if (
        mark.x >= cell.left &&
        mark.y >= cell.top &&
        mark.x + mark.size <= cell.left + cell.width &&
        mark.y + mark.size <= cell.top + cell.height
    ) {
        paint();
        return;
    }
    renderCtx.save();
    renderCtx.beginPath();
    renderCtx.rect(cell.left, cell.top, cell.width, cell.height);
    renderCtx.clip();
    paint();
    renderCtx.restore();
}

// A right-angled triangle on the cell's corner: one leg along the top edge, one down the side.
function drawCellIndicator(
    renderCtx: CanvasRenderingContext2D,
    corner: 'left' | 'right',
    cell: PixelRect,
    color: string,
) {
    const size = CELL_INDICATOR_SIZE;
    const x = corner === 'left' ? cell.left : cell.left + cell.width;
    const end = corner === 'left' ? x + size : x - size;
    paintInside(renderCtx, cell, { x: Math.min(x, end), y: cell.top, size }, () => {
        renderCtx.beginPath();
        renderCtx.moveTo(x, cell.top);
        renderCtx.lineTo(end, cell.top);
        renderCtx.lineTo(x, cell.top + size);
        renderCtx.fillStyle = color;
        renderCtx.fill();
        renderCtx.closePath();
    });
}

function drawCommentIndicator(pass: RenderPass, cardId: string, cell: PixelRect) {
    const color = commentIndicatorColor(pass.sheetCtx.commentCards?.[cardId]?.color);
    drawCellIndicator(pass.renderCtx, 'right', cell, color);
}

function drawTickBox(renderCtx: CanvasRenderingContext2D, cell: PixelRect, rect: CellGlyphRect, checked: boolean) {
    paintInside(renderCtx, cell, rect, () => {
        renderCtx.lineWidth = 1;
        renderCtx.strokeStyle = CHECKBOX_STROKE;
        // The stroke stays inside the rect, so the box is drawn on the very pixels that take its press.
        renderCtx.strokeRect(rect.x + HALF_PIXEL, rect.y + HALF_PIXEL, rect.size - 1, rect.size - 1);
        if (!checked) return;

        renderCtx.beginPath();
        renderCtx.moveTo(rect.x + 2, rect.y + rect.size / 2);
        renderCtx.lineTo(rect.x + rect.size / 2 - 1, rect.y + rect.size - 3);
        renderCtx.lineTo(rect.x + rect.size - 2, rect.y + 2);
        renderCtx.stroke();
        renderCtx.closePath();
    });
}

// The list chevron takes the cell's own text color at low alpha, as a fixed gray would vanish into a dark fill.
const DROPDOWN_CHEVRON_ALPHA = 0.55;

function renderDropdownChevron(pass: RenderPass, look: Readonly<CellAttrs>, cell: PixelRect, box: PixelRect) {
    const { renderCtx } = pass;
    const rect = dropdownChevronRect(box);
    if (!rect) return;

    paintInside(renderCtx, cell, rect, () => {
        renderCtx.save();
        renderCtx.globalAlpha = DROPDOWN_CHEVRON_ALPHA;
        // A cell without a text color of its own takes black, as its text would.
        renderCtx.strokeStyle = pass.hexOf(look.fc || DEFAULT_TEXT_COLOR);
        renderCtx.lineWidth = 1.5;
        renderCtx.lineCap = 'round';
        renderCtx.lineJoin = 'round';
        renderCtx.beginPath();
        // Lucide chevron-down proportions inside the box: full width, middle fifth.
        renderCtx.moveTo(rect.x + 1, rect.y + rect.size * 0.3);
        renderCtx.lineTo(rect.x + rect.size / 2, rect.y + rect.size * 0.7);
        renderCtx.lineTo(rect.x + rect.size - 1, rect.y + rect.size * 0.3);
        renderCtx.stroke();
        renderCtx.restore();
    });
}

// A cell adds its grid lines to the pass's grid path, which drawMain strokes once, both on the cell's own last pixel.
// The right line stops a pixel above the next row, so no stub shows where the cell below draws none.
function addGridLines(
    pass: RenderPass,
    startY: number,
    startX: number,
    endY: number,
    endX: number,
    rightLine: boolean,
) {
    const { gridLines, offsetLeft, offsetTop } = pass;
    if (rightLine) {
        const x = endX + offsetLeft - 2 + HALF_PIXEL;
        gridLines.moveTo(x, startY + offsetTop);
        gridLines.lineTo(x, endY + offsetTop - 1);
    }
    const y = endY + offsetTop - 2 + HALF_PIXEL;
    gridLines.moveTo(startX + offsetLeft - 1, y);
    gridLines.lineTo(endX + offsetLeft - 1, y);
}
