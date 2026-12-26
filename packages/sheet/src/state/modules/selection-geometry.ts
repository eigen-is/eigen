// The pixel box a rect of lines covers on the grid, from the lines' edges as the view lays them out. The overlay places
// what it draws over the grid by it, such as a range a formula picks or a found cell. showDragPreview places the box a
// drag of the selection draws, outside React, as it follows every mouse move, and isDrag tells such a drag from a click.

import type { Rect } from '@workspace/lib/sheets/ops';
import type { Context } from '../context';
import type { GlobalCache, PixelRect } from '../types';
import { lineEdges } from './location';

// A press that moves fewer pixels than this on both axes is a click.
const DRAG_THRESHOLD = 8;

// Null where a line is not laid out.
export function rangeBox(ctx: Pick<Context, 'visibledatarow' | 'visibledatacolumn'>, [r1, c1, r2, c2]: Rect) {
    const [top] = lineEdges(r1, ctx.visibledatarow);
    const bottom = ctx.visibledatarow[r2];
    const [left] = lineEdges(c1, ctx.visibledatacolumn);
    const right = ctx.visibledatacolumn[c2];
    if (![top, bottom, left, right].every(Number.isFinite)) return null;
    return { left, width: right - left - 1, top, height: bottom - top - 1 };
}

// The preview renders once per pane, and each pane's clip shows its part. Null hides it.
export function showDragPreview(container: HTMLDivElement, selector: string, box: PixelRect | null) {
    for (const preview of container.querySelectorAll(selector)) {
        if (!(preview instanceof HTMLElement)) continue;
        if (!box) {
            preview.style.display = 'none';
            continue;
        }
        preview.style.left = `${box.left}px`;
        preview.style.top = `${box.top}px`;
        preview.style.width = `${box.width}px`;
        preview.style.height = `${box.height}px`;
        preview.style.display = 'block';
    }
}

// Whether the press of a move or a fill has become a drag, which it stays when the pointer comes back.
export function isDrag(globalCache: GlobalCache, e: MouseEvent): boolean {
    const start = globalCache.dragCellStartPos;
    if (!start) return true;
    if (Math.max(Math.abs(start.x - e.clientX), Math.abs(start.y - e.clientY)) < DRAG_THRESHOLD) return false;
    globalCache.dragCellStartPos = undefined;
    return true;
}
