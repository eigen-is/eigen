// A document file's table on the doc's grid: its columns' widths fitted to the room the table has, the widths a cell
// over them stores, and the empty cell that stands where a row has none. The document readers build their tables' cells
// with these, so the editor finds nothing to repair in a table when it opens the doc.

import type { JSONContent } from '@tiptap/core';
import { CELL_BORDER_SIDES, MIN_TABLE_COLUMN_PX } from '@workspace/lib/docs/eigendoc';

// findWidth rescans the rows above each row after a rowspan, so a table that merges splits here.
export const MAX_MERGED_ROWS = 2000;

// The columns' widths in px within the room's whole px, which the writer's column holds: a column too thin to draw takes
// the floor and the others scale into what is left, rounded at the running sum so they fill it exactly. At most one
// pass per column, so a reader bounds its columns.
export function fittedColumns(columns: number[], room: number): number[] {
    const px = columns.map((width) => Math.max(0, width));
    const total = px.reduce((sum, width) => sum + width, 0);
    const target = Math.min(Math.floor(room), total);
    const thin = new Set<number>();
    let scale = 1;
    for (let grew = true; grew; ) {
        const free = px.reduce((sum, width, index) => (thin.has(index) ? sum : sum + width), 0);
        scale = free > 0 ? Math.max(0, target - thin.size * MIN_TABLE_COLUMN_PX) / free : 0;
        grew = false;
        for (const [index, width] of px.entries()) {
            if (width > 0 && !thin.has(index) && width * scale < MIN_TABLE_COLUMN_PX) {
                thin.add(index);
                grew = true;
            }
        }
    }
    let before = 0;
    return px.map((width, index) => {
        if (!(width > 0)) return 0;
        if (thin.has(index)) return MIN_TABLE_COLUMN_PX;
        const start = Math.round(before * scale);
        before += width;
        return Math.max(MIN_TABLE_COLUMN_PX, Math.round(before * scale) - start);
    });
}

// A column the grid gives no width is 0 in a cell over others, as the editor gives it on open; over none, null.
export function columnWidths(columnPx: number[], column: number, colspan: number): number[] | null {
    const spanned = columnPx.slice(column, column + colspan);
    return spanned.some((width) => width > 0) ? spanned : null;
}

// Nothing is drawn over the columns a row skips.
const NO_SIDES = Object.fromEntries(CELL_BORDER_SIDES.map(([name]) => [name, 'none']));

// The columns a row skips before or after its cells: one empty cell, as the editor would pad them on open.
export function fillerCell(columnPx: number[], column: number, colspan: number, type = 'tableCell'): JSONContent {
    return {
        type,
        attrs: { colspan, colwidth: columnWidths(columnPx, column, colspan), ...NO_SIDES },
        content: [{ type: 'paragraph' }],
    };
}
