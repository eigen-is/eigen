// Paints the options a list cell shows as pills, side by side from the left of the cell, as Google Sheets shows a
// drop-down's colored options. The cell painter calls drawPills in place of the cell's text once cellPills has chosen
// them. A pill's fill is its color at 14% over the paper and its text the color at 58% over black, both mixed in Oklab
// as CSS's color-mix(in oklab, …) mixes them; an option with no color is gray.

import { hexChannels, parseRgb } from '@workspace/lib/constants/colors';
import type { ListOption } from '@workspace/lib/sheets';
import { cellFontSize } from '@workspace/lib/sheets';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { getFontSet, getMeasureText } from '../modules/fonts';
import type { PixelRect } from '../types';

type Oklab = [lightness: number, a: number, b: number];

// A pill's text sits this far in from its ends, and a pill this far from the next.
const PILL_PADDING = 7;
const PILL_GAP = 3;
const PAPER: Oklab = [1, 0, 0];
const BLACK: Oklab = [0, 0, 0];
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

// A color the door let in that is no hex, such as an rgb(), is read as its hex; one the canvas can't read is gray.
function pillColors(color: string): { fill: string; text: string } {
    const channels = hexChannels(parseRgb(color)?.hex ?? color, [3, 4, 6, 8]);
    if (!channels) return GRAY_PILL;
    const lab = oklab(channels.red, channels.green, channels.blue);
    return { fill: srgbHex(mix(lab, PAPER, 0.14)), text: srgbHex(mix(lab, BLACK, 0.58)) };
}

function mix(color: Oklab, other: Oklab, share: number): Oklab {
    const [lightness, a, b] = color.map((channel, at) => channel * share + other[at] * (1 - share));
    return [lightness, a, b];
}

// Björn Ottosson's matrices, which CSS Color 4 uses.
function oklab(red: number, green: number, blue: number): Oklab {
    const [r, g, b] = [red, green, blue].map((channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
}

// An Oklab color as #rrggbb, each channel clipped to sRGB.
function srgbHex([lightness, a, b]: Oklab): string {
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const linear = [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    return `#${linear
        .map((channel) => {
            const c = Math.min(1, Math.max(0, channel));
            const gamma = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
            return Math.round(gamma * 255)
                .toString(16)
                .padStart(2, '0');
        })
        .join('')}`;
}
