// Small helpers the sheet's state modules share, such as a color as hex, a style as CSS and the used extent a whole row
// or column stops at.

import { parseRgb } from '@workspace/lib/constants/colors';
import { BORDER_LOOK_KEYS } from '@workspace/lib/sheets';
import type { Rect } from '@workspace/lib/sheets/ops';
import { kebabCase } from 'es-toolkit';
import type { Context } from '../context';
import type { Selection } from '../types';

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

// Fills ${name} slots in a template, and leaves a slot it has no value for as it is.
export function replaceHtml(template: string, values: Record<string, string | number>): string {
    return template.replace(/\$\{(\w+)\}/g, (slot, name) => (values[name] === undefined ? slot : String(values[name])));
}

// Sorts cells row by row, as a person reads them.
export function byRow(a: { r: number; c: number }, b: { r: number; c: number }): number {
    return a.r - b.r || a.c - b.c;
}

const BORDER_KEYS = new Set<string>(BORDER_LOOK_KEYS.map(([, key]) => key));

// A whole row or column stops at the sheet's last used row or column, so a writer reads no empty cells past it. A cell
// is used when it holds a value, a look other than a border, or a merge. A dragged range stays as selected.
export function clipToUsedExtent(ctx: Pick<Context, 'book' | 'currentSheetId'>, selections: Selection[]): Selection[] {
    const wholeRows = selections.map((s) => s.column_select === true);
    const wholeColumns = selections.map((s) => s.row_select === true);
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || (!wholeRows.includes(true) && !wholeColumns.includes(true))) return selections;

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
    const rowClipCols = selections.filter((_, i) => wholeRows[i]).map((s) => s.column);
    const colClipRows = selections.filter((_, i) => wholeColumns[i]).map((s) => s.row);
    const used = sheet.extent();
    const borders: Rect[] = [];
    for (const { r0, c0, r1, c1, look } of sheet.lookSpans([
        0,
        0,
        Math.max(used.lastRow, 0),
        Math.max(used.lastColumn, 0),
    ])) {
        const keys = Object.keys(look);
        if (keys.some((key) => !BORDER_KEYS.has(key))) {
            lastRow = Math.max(lastRow, r1);
            lastColumn = Math.max(lastColumn, c1);
        } else if (keys.length > 0) {
            borders.push([r0, c0, r1, c1]);
        }
    }
    for (const [r0, c0, r1, c1] of borders) {
        if (r1 > lastRow && rowClipCols.some(([from, to]) => c1 >= from && c0 <= to)) lastRow = r1;
        if (c1 > lastColumn && colClipRows.some(([from, to]) => r1 >= from && r0 <= to)) lastColumn = c1;
    }
    return selections.map((selection, i) => ({
        ...selection,
        row: wholeRows[i] ? [selection.row[0], lastRow] : selection.row,
        column: wholeColumns[i] ? [selection.column[0], lastColumn] : selection.column,
    }));
}
