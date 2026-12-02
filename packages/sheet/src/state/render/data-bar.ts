// A conditional format's data bar, drawn inside a cell's padded rect for the cell painter. A positive bar takes the
// rule's colors, a gradient when it gives two; a negative bar is always red, solid or fading from white, and ends at
// the axis.

import type { DataBar } from '../../engine/conditional-format';

const NEGATIVE = '#ff0000';

export function drawDataBar(
    renderCtx: CanvasRenderingContext2D,
    bar: DataBar,
    x: number,
    y: number,
    w: number,
    h: number,
) {
    const minus = bar.valueType === 'minus';
    const width = w * (minus ? bar.minusLen : bar.plusLen) * bar.valueLen;
    const left = minus ? x + w * bar.minusLen - width : x + (bar.plusLen === 1 ? 0 : w * bar.minusLen);
    const [first, second] = minus ? ['#ffffff', NEGATIVE] : bar.format;
    if (bar.format.length > 1) {
        const gradient = renderCtx.createLinearGradient(left, y, left + width, y);
        gradient.addColorStop(0, first);
        gradient.addColorStop(1, second);
        renderCtx.fillStyle = gradient;
    } else {
        renderCtx.fillStyle = minus ? NEGATIVE : first;
    }
    renderCtx.fillRect(left, y, width, h);
    renderCtx.lineWidth = 1;
    renderCtx.strokeStyle = minus ? NEGATIVE : first;
    renderCtx.strokeRect(left, y, width, h);
}
