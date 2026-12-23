// What lies over each cell of one paint, such as its merge or the rule that has it, from the records the paint reads
// once over its rectangle. The window's cells are laid out once into a grid, a later item over an earlier one, so a
// cell costs one read. A cell past the window, which the text overflow asks about, walks the items, last first.

import type { Rect } from '@workspace/lib/sheets/ops';
import { covers } from '@workspace/lib/sheets/rect';

export function inViewLookup<T>(
    window: Rect,
    items: readonly { readonly ranges: readonly Rect[]; readonly value: T }[],
): (r: number, c: number) => T | undefined {
    if (items.length === 0) return () => undefined;
    const [top, left, bottom, right] = window;
    const width = right - left + 1;
    const inView: (T | undefined)[] = [];
    for (const { ranges, value } of items) {
        for (const [rangeTop, rangeLeft, rangeBottom, rangeRight] of ranges) {
            for (let r = Math.max(rangeTop, top); r <= Math.min(rangeBottom, bottom); r += 1) {
                const from = (r - top) * width - left;
                for (let c = Math.max(rangeLeft, left); c <= Math.min(rangeRight, right); c += 1) {
                    inView[from + c] = value;
                }
            }
        }
    }
    return (r, c) => {
        if (covers(window, r, c)) return inView[(r - top) * width + c - left];
        for (let at = items.length - 1; at >= 0; at -= 1) {
            if (items[at].ranges.some((range) => covers(range, r, c))) return items[at].value;
        }
        return undefined;
    };
}
