// One column of a sheet compared with one value, `column = key` or `column <> key`: the array of the answers,
// stored as an array stores a range, one element for every run of rows that answer the same. Every row answers
// the same but those that hold the key, an error or, for a key a blank equals, no cell. Those rows are lists the
// column's index has, and one walk over the lists in row order makes the array: no cell is compared. Only the
// first ask at a version, when the index has no answer yet, reads the same lists from the cells.

import type { Column } from '../store/column';
import { CellKind, KIND_MASK } from '../store/column';
import { ColumnIndex, emptyStretches, firstFrom } from '../store/column-index';
import type { StringTable } from '../store/strings';
import { textKey } from '../values/text-order';
import type { ArrayValue, Reference, Scalar } from '../values/value';
import { arrayOf, heightOf, isError } from '../values/value';
import type { Evaluator } from './evaluator';
import { holds } from './search';

// `keyFirst` says the key is the left operand, whose error then comes before a cell's.
export function selection(
    ctx: Evaluator,
    area: Reference,
    key: Scalar,
    equal: boolean,
    keyFirst: boolean,
): Scalar | ArrayValue {
    const { workbook } = ctx;
    const { strings } = workbook;
    const { top } = area;
    const rows = heightOf(area);
    const column: Column | undefined = workbook.sheets[area.sheet].columns[area.left];
    const end = column === undefined ? top : Math.max(top, Math.min(top + rows, column.length));
    const failed = isError(key) ? key : null;
    const blank = key === null || key === 0 || key === '' || key === false;
    // What a row answers that is in no list.
    const other = failed ?? !equal;
    const items: Scalar[] = [];
    const ends: number[] = [];
    let done = 0;
    let last: Scalar | undefined;
    // The rows up to `to` that have no answer yet answer `value`, in the run before them when it answers the same.
    const add = (to: number, value: Scalar): void => {
        if (to <= done) return;
        if (value === last) ends[ends.length - 1] = to;
        else {
            items.push(value);
            ends.push(to);
            last = value;
        }
        done = to;
    };
    if (column !== undefined && end > top) {
        // The kinds of cell that can answer otherwise. A blank equals 0, "" and FALSE, so an empty cell equals each
        // of them as the key, and all three when it is the key.
        const kinds: number[] = [];
        if (typeof key === 'number' || key === null) kinds.push(CellKind.Number);
        if (typeof key === 'string' || key === null) kinds.push(CellKind.Text);
        if (typeof key === 'boolean' || key === null) kinds.push(CellKind.Boolean);
        if (blank) kinds.push(CellKind.Empty);
        if (column.errors > 0 && !(failed !== null && keyFirst)) kinds.push(CellKind.Error);
        // The rows of each kind that do, and where those of the range start. Once the index has no answer, at the
        // first ask of a version, every list is read from the cells.
        const lists: (readonly number[])[] = [];
        const at: number[] = [];
        const num = typeof key === 'number' ? key : 0;
        const text = typeof key === 'string' ? key : '';
        let scan = false;
        for (const kind of kinds) {
            const sought = kind === CellKind.Text ? strings.find(textKey(text)) : Number(key === true);
            const listed: readonly number[] | null = scan ? null : ColumnIndex.rows(column, strings, kind, num, sought);
            scan = listed === null;
            const list = listed ?? read(strings, column, top, end, kind, num, sought);
            lists.push(list);
            at.push(kind === CellKind.Empty ? firstFrom(list, top + 1) & ~1 : firstFrom(list, top));
        }
        const { kind: cells, ref } = column;
        // No row is in two lists: the one whose next row comes first is read up to the next row of any other.
        for (;;) {
            let next = -1;
            let first = end;
            let until = end;
            for (let s = 0; s < lists.length; s += 1) {
                const row = at[s] < lists[s].length ? lists[s][at[s]] : end;
                if (row < first) {
                    until = first;
                    first = row;
                    next = s;
                } else if (row < until) until = row;
            }
            if (next < 0) break;
            const kind = kinds[next];
            const list = lists[next];
            // The empty cells are listed as stretches: a first row, then the row after the last.
            const step = kind === CellKind.Empty ? 2 : 1;
            let i = at[next];
            for (; i < list.length && list[i] < until; i += step) {
                const row = list[i];
                // The rows of a number also list the text cells that read as it, which do not equal it.
                if ((cells[row] & KIND_MASK) !== kind) continue;
                let to = row + 1;
                if (kind === CellKind.Empty) to = Math.min(list[i + 1], end);
                else if (kind !== CellKind.Error) {
                    // The rows of the key that follow one another are one stretch.
                    while (
                        i + 1 < list.length &&
                        list[i + 1] === to &&
                        to < until &&
                        (cells[to] & KIND_MASK) === kind
                    ) {
                        i += 1;
                        to += 1;
                    }
                }
                add(row - top, other);
                add(to - top, kind === CellKind.Error ? workbook.error(ref[row]) : equal);
            }
            at[next] = i;
        }
    }
    add(end - top, other);
    // Under the column's last cell the range holds blanks.
    add(rows, blank ? equal : other);
    // What is spent is what is stored, whichever way the lists were read: never more runs than rows.
    ctx.recalc.spend(items.length);
    return arrayOf(rows, 1, items, items.length === rows ? null : new Int32Array(ends));
}

// What the index lists of the rows from `top` up to `end`, read from the cells.
function read(
    strings: StringTable,
    column: Column,
    top: number,
    end: number,
    kind: number,
    num: number,
    ref: number,
): number[] {
    if (kind === CellKind.Empty) return emptyStretches(column, top, end);
    const { kind: cells } = column;
    const rows: number[] = [];
    for (let row = top; row < end; row += 1) {
        if (kind === CellKind.Error ? (cells[row] & KIND_MASK) === kind : holds(strings, column, row, kind, num, ref)) {
            rows.push(row);
        }
    }
    return rows;
}
