// The edits whose ops depend on values only the worker holds exactly, such as a sort by computed values: the tab sends
// an intent, and the worker builds its ops over the book it holds once it has computed it. A builder is pure over the
// book's handle, so every builder reads what a reader reads. A sort is a reorder of the rows that show, by one key
// column or several, each ascending or descending, the blanks last either way and ties in the order they stood.

import { compareValues } from '@workspace/formula';
import { isError } from '@workspace/formula/format';
import type { Op, Rect } from '@workspace/lib/sheets/ops';
import { filteredRows, runsOutside } from './block-ops';
import type { Book, Literal } from './handle';

// A column a sort orders by. A later key orders only the rows the keys before it tie.
export type SortKey = { column: number; ascending: boolean };
// A sort of the rows of `rect` by its keys.
export type Intent = { kind: 'sort'; sheet: string; rect: Rect; keys: readonly SortKey[] };

// The ops of an intent over the book as it is now, none when it would change nothing.
export function deriveOps(book: Book, { sheet: id, rect, keys }: Intent): Op[] {
    const sheet = book.sheet(id);
    if (!sheet) return [];
    const [top, , bottom] = rect;
    // Every hidden row keeps its place, as Excel and Google Sheets sort, though a writer lands on rows hidden by hand.
    const hidden = sheet.lines('rows').flatMap(([span, { hidden }]) => (hidden ? [span] : []));
    const rows = runsOutside(top, bottom, [...filteredRows(sheet), ...hidden]).flatMap(([first, last]) =>
        Array.from({ length: last - first + 1 }, (_, at) => first + at),
    );
    const columns = keys.map(({ column, ascending }) => ({
        sign: ascending ? 1 : -1,
        values: rows.map((row) => sheet.value(row, column)),
    }));
    const sorted = rows.map((_, at) => at);
    // Array.sort is stable, so rows every key ties keep their order both ways.
    sorted.sort((a, b) => {
        for (const { sign, values } of columns) {
            const order = compareKeys(values[a], values[b], sign);
            if (order !== 0) return order;
        }
        return 0;
    });
    const order = Array.from({ length: bottom - top + 1 }, (_, at) => at);
    let moved = false;
    for (const [at, from] of sorted.entries()) {
        order[rows[at] - top] = rows[from] - top;
        moved ||= at !== from;
    }
    return moved ? [{ kind: 'reorder', sheet: id, rect, rows: true, order }] : [];
}

// Numbers, texts and booleans, then errors, which tie with each other, and blanks last either way, as in Excel.
function compareKeys(x: Literal | null, y: Literal | null, sign: number): number {
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    if (isError(x) || isError(y)) return sign * (Number(isError(x)) - Number(isError(y)));
    return sign * compareValues(x, y);
}
