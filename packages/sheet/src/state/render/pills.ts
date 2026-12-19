// Paints the options a list cell shows as pills, side by side from the left of the cell, as Google Sheets shows a
// drop-down's colored options. The cell painter calls drawPills in place of the cell's text once cellPills has chosen
// them. A pill's fill is its color's soft tone over the paper, as a card's, and its text that tone's color at 58% over
// black, mixed in Oklab as CSS's color-mix(in oklab, …) mixes it; an option with no color is gray.

import { mixOklab, softHex } from '@workspace/lib/background';
import { parseRgb, softTone } from '@workspace/lib/constants/colors';
import type { ListOption } from '@workspace/lib/sheets';
import { cellFontSize } from '@workspace/lib/sheets';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { getFontSet, getMeasureText } from '../modules/fonts';
import type { PixelRect } from '../types';

// A pill's text sits this far in from its ends, and a pill this far from the next.
const PILL_PADDING = 7;
const PILL_GAP = 3;
const BLACK = '#000000';
const GRAY_PILL = { fill: '#f1f5f9', text: '#0f172a' };

// The pills centered up and down in the cell's font, clipped to its text box.
export function drawPills(
    renderCtx: CanvasRenderingContext2D,
    pills: readonly ListOption[],
    look: Readonly<CellAttrs>,
    box: PixelRect,
) {
    const font = getFontSet(look);
    // The font size in pixels and two pixels above and below it.
    const height = Math.round((cellFontSize(look.fs) * 4) / 3) + 4;
    const top = box.top + (box.height - height) / 2;
    renderCtx.save();
    renderCtx.beginPath();
    renderCtx.rect(box.left, box.top, box.width, box.height);
    renderCtx.clip();
    renderCtx.font = font;
    renderCtx.textBaseline = 'middle';
    let left = box.left + 2;
    for (const { text, color } of pills) {
        if (left >= box.left + box.width) break;
        const width = getMeasureText(text, renderCtx, font).width + 2 * PILL_PADDING;
        const tone = color === undefined ? GRAY_PILL : pillColors(color);
        renderCtx.beginPath();
        renderCtx.roundRect(left, top, width, height, height / 2);
        renderCtx.fillStyle = tone.fill;
        renderCtx.fill();
        renderCtx.fillStyle = tone.text;
        renderCtx.fillText(text, left + PILL_PADDING, top + height / 2);
        left += width + PILL_GAP;
    }
    renderCtx.restore();
}

// A color the door let in that is no hex, such as an rgb(), is read as its hex.
function pillColors(color: string): { fill: string; text: string } {
    const hex = parseRgb(color)?.hex ?? color;
    return { fill: softHex(hex), text: mixOklab(BLACK, softTone(hex).color, 0.58) };
}
