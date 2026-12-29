// What every writer of a spreadsheet file settles alike, whatever the format: the names its sheets are written under, the
// sheet it opens on, the area of a sheet's filter, the order it meets a sheet's cells in, the walk along its rows or
// columns, and how much text it holds before it hands a piece on.

import { legalSheetNames, REFERENCE_COLUMN_COUNT } from '@workspace/lib/sheets';
import type { Rect, Span } from '@workspace/lib/sheets/ops';
import type { Sheet } from '@workspace/sheet/engine';
import type { Lost } from '../../document/transform/protocol';
import type { LookLayout, LookRows } from './looks';

// The characters of a part handed over at once.
export const BATCH_CHARS = 1024 * 1024;

// Excel keeps History for itself, and each name a sheet changes for it is counted.
export function sheetNames(sheets: readonly { name: string }[], lost: Lost): string[] {
    const written = legalSheetNames(
        sheets.map(({ name }) => name),
        ['History'],
    );
    for (const [index, { name }] of sheets.entries()) if (written[index] !== name) lost('sheet-names-changed');
    return written;
}

// The first sheet a program shows, which it opens on. No program takes a book that hides every sheet: then the first is
// shown, as the import shows it.
export function activeTabOf(sheets: readonly Sheet[]): number {
    return Math.max(
        sheets.findIndex(({ fields }) => fields.hide !== 1),
        0,
    );
}

// The area a sheet's filter spans.
export function filterArea(sheet: Sheet): Rect | undefined {
    const [filter] = sheet.records('filter').values();
    return filter?.rect;
}

// A cell as one number, which sorts row by row.
export function cellKey(row: number, column: number): number {
    return row * REFERENCE_COLUMN_COUNT + column;
}

// The cells that hold a value or a formula, each once by cellKey, ascending.
export function valueKeys(sheet: Sheet): Float64Array {
    const keys: number[] = [];
    for (const { r, c } of sheet.values()) keys.push(cellKey(r, c));
    return Float64Array.from(keys).sort();
}

// Walks ascending spans from the start of an axis: what holds a line, and the last line from there that is held alike.
export function spanWalk<T>(spans: Iterable<readonly [Span, T]>): (at: number) => { held?: T; last: number } {
    const walk = spans[Symbol.iterator]();
    let next = walk.next();
    return (at) => {
        while (!next.done && next.value[0][1] < at) next = walk.next();
        if (next.done) return { last: Number.POSITIVE_INFINITY };
        const [[first, last], held] = next.value;
        return first <= at ? { held, last } : { last: first - 1 };
    };
}

export function* lookRows(layout: LookLayout): Generator<readonly [Span, LookRows]> {
    for (const rows of layout.rows()) yield [[rows.first, rows.last], rows];
}
