// A sheet's grid as a reader hands it on, whatever the format: the cells that hold something, the looks that lie over
// the columns' own where no cell does, and the rows with a height or a flag. A look or a row that repeats stays one
// span, so a filler to the end of the grid costs nothing. The bands and the row lines are made from it.

import { REFERENCE_COLUMN_COUNT } from '@workspace/lib/sheets';
import type { CellAttrs, CellContent, LineAttrs, Rect, SheetFields, Span } from '@workspace/lib/sheets/ops';
import type { OutputBudget } from './book';

export type Look = {
    // What every cell of the format wears, its number format in `fa` with month and minute in the Google convention.
    attrs: CellAttrs;
    // Whether its number format shows a date; one numfmt can't parse shows General, so it shows none.
    isDate: boolean;
};

// A place the grid holds: a cell, or a look alone, which a fill, a font color or a border shows on an empty cell.
export type GridCell = { row: number; column: number; look: Look; cell?: CellContent };

export type LookSpan = { rows: Span; columns: Span; look: Look };

export type RowLine = {
    // In points, as written.
    height?: number;
    // A height the user set by hand, which an edit never refits.
    custom?: boolean;
    hidden?: boolean;
};

export type Grid = {
    cells: GridCell[];
    // Ascending by row, no two over one place.
    looks: readonly LookSpan[];
    // Ascending, each row once.
    rows: readonly [Span, RowLine][];
};

// A sheet past its grid, as far as the grid's rows and bands depend on it.
export type GridFrame = {
    fields: Omit<SheetFields, 'name' | 'order' | 'hide'> & { defaultColWidth: number; defaultRowHeight: number };
    // Ascending, each column once.
    columns: [Span, LineAttrs][];
    // The looks of the columns that have one of their own, ascending, each column once.
    looks: [Span, Look][];
    merges: Rect[];
};

// The grid's key of a cell, unique within a sheet.
export function cellKey(r: number, c: number): number {
    return r * REFERENCE_COLUMN_COUNT + c;
}

// The merges of a sheet, each charged its cells before they are walked. One that crosses another is left out.
export function mergeList(charge: OutputBudget['charge']): { merges: Rect[]; add(rect: Rect): void } {
    const merges: Rect[] = [];
    const covered = new Set<number>();
    return {
        merges,
        add: (rect) => {
            const [top, left, bottom, right] = rect;
            charge((bottom - top + 1) * (right - left + 1), 0);
            const keys: number[] = [];
            for (let row = top; row <= bottom; row++)
                for (let column = left; column <= right; column++) keys.push(cellKey(row, column));
            if (keys.some((key) => covered.has(key))) return;
            for (const key of keys) covered.add(key);
            merges.push(rect);
        },
    };
}

// The first of ascending spans that never overlap to end at `index` or past it, by its place in the list.
export function firstReaching(spans: readonly [Span, unknown][], index: number): number {
    let low = 0;
    let high = spans.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (spans[middle][0][1] < index) low = middle + 1;
        else high = middle;
    }
    return low;
}

// What the span holding `index` carries; undefined between them.
export function spanAt<T>(spans: readonly [Span, T][], index: number): T | undefined {
    const at = firstReaching(spans, index);
    return at < spans.length && spans[at][0][0] <= index ? spans[at][1] : undefined;
}

// Whether a look shows on a cell with nothing in it: a fill, a font color or a border.
export function showsEmpty({ attrs: { bg, fc, bdt, bdb, bdl, bdr, bdd } }: Look): boolean {
    return bg !== undefined || fc !== undefined || (bdt ?? bdb ?? bdl ?? bdr ?? bdd) !== undefined;
}
