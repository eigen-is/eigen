// The edits whose ops depend on values only the worker holds exactly, such as a sort by computed values: the tab sends
// an intent, and the worker builds its ops over the book it holds once it has computed it. A builder is pure over the
// book's handle, so every builder reads what a reader reads. A sort is a reorder of the rows that show, by one column,
// the blanks last either way and ties in the order they stood, as in Excel.

import { compareValues } from '@workspace/formula';
import { isError } from '@workspace/formula/format';
import type { Op, Rect } from '@workspace/lib/sheets/ops';
import { filteredRows, runsOutside } from './block-ops';
import type { Book } from './handle';

// A sort of the rows of `rect` by the values of `column`.
export type Intent = { kind: 'sort'; sheet: string; rect: Rect; column: number; ascending: boolean };

// The ops of an intent over the book as it is now, none when it would change nothing.
export function deriveOps(book: Book, { sheet: id, rect, column, ascending }: Intent): Op[] {
    const sheet = book.sheet(id);
    if (!sheet) return [];
    const [top, , bottom] = rect;
    // Every hidden row keeps its place, as Excel and Google Sheets sort, though a writer lands on rows hidden by hand.
    const hidden = sheet.lines('rows').flatMap(([span, { hidden }]) => (hidden ? [span] : []));
    const rows = runsOutside(top, bottom, [...filteredRows(sheet), ...hidden]).flatMap(([first, last]) =>
        Array.from({ length: last - first + 1 }, (_, at) => first + at),
    );
    const keys = rows.map((row) => sheet.value(row, column));
    const sign = ascending ? 1 : -1;
    const sorted = rows.map((_, at) => at);
    // Array.sort is stable, so equal keys keep their order both ways.
    sorted.sort((a, b) => {
        const x = keys[a];
        const y = keys[b];
        if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
        // Numbers, texts and booleans, then errors, which tie with each other.
        if (isError(x) || isError(y)) return sign * (Number(isError(x)) - Number(isError(y)));
        return sign * compareValues(x, y);
    });
    const order = Array.from({ length: bottom - top + 1 }, (_, at) => at);
    let moved = false;
    for (const [at, from] of sorted.entries()) {
        order[rows[at] - top] = rows[from] - top;
        moved ||= at !== from;
    }
    return moved ? [{ kind: 'reorder', sheet: id, rect, rows: true, order }] : [];
}
