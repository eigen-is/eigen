// Small helpers the sheet's state modules share, such as a color as hex, a style as CSS and the used extent a whole row
// or column stops at.

import { parseRgb } from '@workspace/lib/constants/colors';
import { BORDER_LOOK_KEYS } from '@workspace/lib/sheets';
import { kebabCase } from 'es-toolkit';
import type { Context } from '../context';
import type { Selection, TakenRange } from '../types';

// A browser's rgb() or rgba() as the #rrggbb the sheet stores, its alpha dropped. Any other color comes back as it is.
export function rgbToHex(color: string): string {
    return parseRgb(color)?.hex ?? color;
}

// A cell style object as an inline CSS declaration list, to be escaped before use: its values come from the
// cell, and a color can hold a quote that closes the style attribute.
export function styleObjectToCss(style: Record<string, string>): string {
    return Object.entries(style)
        .map(([key, value]) => `${kebabCase(key)}:${value};`)
        .join('');
}

// Sorts cells row by row, as a person reads them.
export function byRow(a: { r: number; c: number }, b: { r: number; c: number }): number {
    return a.r - b.r || a.c - b.c;
}

const BORDER_KEYS = new Set<string>(BORDER_LOOK_KEYS.map(([, key]) => key));

// The range with a whole column ending at `lastRow` and a whole row at `lastColumn`: the end a range holds is where the
// grid ended as it was taken. A caller may give one line as `[n]`.
export function endingAt<R extends TakenRange>(range: R, lastRow: number, lastColumn: number): R {
    const [top, bottom = top] = range.row;
    const [left, right = left] = range.column;
    return {
        ...range,
        row: [top, range.column_select ? lastRow : bottom],
        column: [left, range.row_select ? lastColumn : right],
    };
}

// A whole row or column stops at the sheet's last used row or column, so a writer reads no empty cells past it. A cell
// is used when it holds a value, a look other than a border, or a merge. A dragged range stays as selected.
export function clipToUsedExtent(ctx: Pick<Context, 'book' | 'currentSheetId'>, selection: Selection): Selection {
    const { row, column, row_select, column_select } = selection;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || (!row_select && !column_select)) return selection;

    // The extent of the data is sheet-wide, so a click on an empty column still reaches the last row with data.
    let lastRow = 0;
    let lastColumn = 0;
    for (const { r, c } of sheet.values()) {
        lastRow = Math.max(lastRow, r);
        lastColumn = Math.max(lastColumn, c);
    }
    for (const { rect } of sheet.records('merge').values()) {
        lastRow = Math.max(lastRow, rect[2]);
        lastColumn = Math.max(lastColumn, rect[3]);
    }
    // A border counts only along the selection's own axis. One elsewhere would seed a tick box or border thousands of
    // cells past the data.
    const used = sheet.extent();
    for (const { r0, c0, r1, c1, look } of sheet.lookSpans([
        0,
        0,
        Math.max(used.lastRow, 0),
        Math.max(used.lastColumn, 0),
    ])) {
        const keys = Object.keys(look);
        if (keys.length === 0) continue;
        const bordersOnly = keys.every((key) => BORDER_KEYS.has(key));
        if (!bordersOnly || (column_select && c1 >= column[0] && c0 <= column[1])) lastRow = Math.max(lastRow, r1);
        if (!bordersOnly || (row_select && r1 >= row[0] && r0 <= row[1])) lastColumn = Math.max(lastColumn, c1);
    }
    return endingAt(selection, lastRow, lastColumn);
}
