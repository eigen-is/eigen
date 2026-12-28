// Where a file's floating chart or picture lies on the grid Eigen lays out: what its cells come to in px, and its box
// held on the grid. Each spreadsheet reader finds the cells or the lengths in its own markup.

import { sheetFloatingBox } from '@workspace/lib/sheets';
import type { SheetContent } from '@workspace/lib/sheets/ops';
import type { Box } from '@workspace/lib/vector';

// The laid-out pixels of the first `count` lines, a hidden one none and one without a size the default.
export function linesLength(lines: SheetContent['rows'], fallback: number, count: number): number {
    let length = count * fallback;
    for (const [[first, last], { size, hidden }] of lines) {
        if (first >= count) break;
        length += (Math.min(last, count - 1) - first + 1) * ((hidden ? 0 : (size ?? fallback)) - fallback);
    }
    return length;
}

// Rounded to whole px and held on the grid by sheetFloatingBox, the clamp every sheet writer uses.
export function floatingBox({ x, y, width, height }: Omit<Box, 'angle'>): Omit<Box, 'angle'> {
    return sheetFloatingBox({
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
    });
}
