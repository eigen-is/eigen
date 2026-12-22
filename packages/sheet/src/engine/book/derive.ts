// The edits whose ops depend on values only the worker holds exactly: the tab sends an intent, and the worker builds its
// ops over the book it holds once it has computed it. A builder is pure over the book's handle, so every builder reads
// what a reader reads. A sort is a reorder of the rows that show, by one key column or several, the blanks last either
// way and ties in the order they stood. A paste of values writes what copied cells show, and leaves all else in place.

import { compareValues } from '@workspace/formula';
import { isError } from '@workspace/formula/format';
import type { CellContent, Op, Rect, Span } from '@workspace/lib/sheets/ops';
import { isEqual } from 'es-toolkit';
import type { Landing } from './block-ops';
import { blockInput, filteredRows, MAX_LISTED_CELLS, runsOutside, tileLane } from './block-ops';
import type { Book, Sheet } from './handle';

// A column a sort orders by. A later key orders only the rows the keys before it tie.
export type SortKey = { column: number; ascending: boolean };
// A sort of the rows of `rect` by its keys.
type Sort = { kind: 'sort'; sheet: string; rect: Rect; keys: readonly SortKey[] };
// The values of the cells at `rows` and `columns` of the sheet `from`, tiled over `target`.
type PasteValues = {
    kind: 'values';
    sheet: string;
    target: Rect;
    from: string;
    rows: readonly number[];
    columns: readonly number[];
};
export type Intent = Sort | PasteValues;

// The ops of an intent over the book as it is now, none when it would change nothing.
export function deriveOps(book: Book, intent: Intent): Op[] {
    return intent.kind === 'sort' ? sortOps(book, intent) : valuesOps(book, intent);
}

function sortOps(book: Book, { sheet: id, rect, keys }: Sort): Op[] {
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
    // Array.sort is stable, so rows every key ties keep their order both ways. Blanks go last either way, and errors
    // after numbers, texts and booleans, tying with each other, as in Excel.
    sorted.sort((a, b) => {
        for (const { sign, values } of columns) {
            const x = values[a];
            const y = values[b];
            if (x === null || y === null) {
                if (x !== y) return x === null ? 1 : -1;
                continue;
            }
            const order = isError(x) || isError(y) ? Number(isError(x)) - Number(isError(y)) : compareValues(x, y);
            if (order !== 0) return sign * order;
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

// Whether a merge hides the cell under its first one.
function covered(sheet: Sheet, row: number, column: number): boolean {
    const merge = sheet.merge(row, column);
    return merge !== undefined && (merge[0] !== row || merge[1] !== column);
}

function valuesOps(book: Book, { sheet: id, target, from, rows, columns }: PasteValues): Op[] {
    const sheet = book.sheet(id);
    const copied = book.sheet(from);
    if (!sheet || !copied) return [];
    const [top, left, bottom, right] = target;
    const read = (row: number, column: number): CellContent | null => {
        const value = covered(copied, row, column) ? null : copied.value(row, column);
        if (value === null) return null;
        return isError(value) ? { v: value.text, e: 1 } : { v: value };
    };
    const filtered = filteredRows(sheet);
    const merges = sheet.mergesIn(target);
    const landings: Landing[] = [];
    // Each copied column tiles down every column it lands on, as a fill does.
    for (const [j, column] of columns.entries()) {
        const held = rows.map((row) => read(row, column));
        const repeats = held.map((content, i) => isEqual(content, held[(i + rows.length - 1) % rows.length]));
        for (let at = left + j; at <= right; at += columns.length) {
            // A merge that stays shows its first cell alone, so the cells it covers are not written.
            const under = merges
                .filter((merge) => merge[1] <= at && at <= merge[3])
                .map((merge): Span => [merge[1] === at ? merge[0] + 1 : merge[0], merge[2]]);
            const lanes = runsOutside(top, bottom, [...filtered, ...under]);
            for (const [first, last, index] of tileLane(top, repeats, lanes)) {
                landings.push({ rect: [first, at, last, at], from: [rows[index], column], content: held[index] });
            }
            // No batch this long is taken, and the landings of a whole sheet would fill the worker's memory.
            if (landings.length > MAX_LISTED_CELLS) return [blockInput(sheet, landings)];
        }
    }
    // An input takes the link off a cell, so a cell that held one is written again with it, as one typed over is.
    const linked = sheet.links(target).flatMap(({ row, column, link }): Landing[] => {
        if (sheet.row(row).filtered || covered(sheet, row, column)) return [];
        const source = [rows[(row - top) % rows.length], columns[(column - left) % columns.length]] as const;
        const content = read(...source);
        return content ? [{ rect: [row, column, row, column], from: source, content: { ...content, link } }] : [];
    });
    return [landings, linked].filter(({ length }) => length > 0).map((landed) => blockInput(sheet, landed));
}
