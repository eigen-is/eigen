// A conditional format's data bar, drawn inside a cell's padded rect for the cell painter. A positive bar takes the
// rule's color; a negative bar is always red and ends at the axis.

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
    const color = minus ? NEGATIVE : bar.color;
    renderCtx.fillStyle = color;
    renderCtx.fillRect(left, y, width, h);
    renderCtx.lineWidth = 1;
    renderCtx.strokeStyle = color;
    renderCtx.strokeRect(left, y, width, h);
}
