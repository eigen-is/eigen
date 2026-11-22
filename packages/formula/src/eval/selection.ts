// One column of a sheet compared with one value, `column = key` or `column <> key`: the array of the answers,
// stored as an array stores a range, one element for every run of rows that answer the same. The rows that hold
// the key, an error or no cell are read from the column's index, and no cell is compared. Only the first ask at a
// version reads the cells, as the index then has no answer yet, and makes the same array, so nothing that reads it
// depends on which way it was made.

import type { Column } from '../store/column';
import { CellKind, KIND_MASK } from '../store/column';
import { ColumnIndex, firstFrom } from '../store/column-index';
import { CALC } from '../values/errors';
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
    const held = column === undefined ? 0 : Math.max(0, Math.min(rows, column.length - top));
    const end = top + held;
    const failed = isError(key) ? key : null;
    const blank = key === null || key === 0 || key === '' || key === false;
    // What a row answers that holds neither the key nor an error, and what the rows under the column's last cell do.
    const other = failed ?? !equal;
    const under = blank ? equal : other;
    // By kind, what a cell holds that equals the key: its number, or the id of its text or of its boolean, and NaN
    // where no cell of the kind does. An empty cell equals 0, "" and FALSE, and an error is read where it comes
    // before the key's, from the right.
    const sought = new Float64Array(5).fill(Number.NaN);
    if (failed === null) {
        if (typeof key === 'number' || key === null) sought[CellKind.Number] = key ?? 0;
        if (typeof key === 'string' || key === null) sought[CellKind.Text] = strings.find(textKey(key ?? ''));
        if (typeof key === 'boolean' || key === null) sought[CellKind.Boolean] = Number(key ?? false);
    }
    if (blank) sought[CellKind.Empty] = 0;
    if (column !== undefined && column.errors > 0 && !(failed !== null && keyFirst)) sought[CellKind.Error] = 0;
    // The rows of each kind sought, from the index, unless it has no answer yet and the cells are read.
    const kinds: number[] = [];
    const lists: (readonly number[])[] = [];
    let scan = false;
    for (let kind = 0; column !== undefined && held > 0 && kind < sought.length && !scan; kind += 1) {
        if (Number.isNaN(sought[kind])) continue;
        const listed = ColumnIndex.rows(column, strings, kind, sought[kind], sought[kind]);
        if (listed === null) scan = true;
        else {
            kinds.push(kind);
            lists.push(listed);
        }
    }
    // Where each list's rows in the range start. The answers make at most a run per row read, or two per stretch
    // of rows listed, and one more under the column's last cell.
    let stretches = 0;
    const at: number[] = [];
    for (const [s, list] of lists.entries()) {
        const empty = kinds[s] === CellKind.Empty;
        const from = empty ? firstFrom(list, top + 1) & ~1 : firstFrom(list, top);
        stretches += empty ? (firstFrom(list, end) - from + 1) >> 1 : firstFrom(list, end) - from;
        at.push(from);
    }
    if (!ctx.recalc.room((scan ? held : Math.min(2 * stretches + 1, held)) + 1)) return CALC;
    const items: Scalar[] = [];
    const ends: number[] = [];
    // The rows up to `to` that have no answer yet answer `value`, in the run before them when it answers the same.
    const add = (to: number, value: Scalar): void => {
        const last = ends.length - 1;
        if (last >= 0 && to <= ends[last]) return;
        if (last >= 0 && items[last] === value) ends[last] = to;
        else if (to > 0) {
            items.push(value);
            ends.push(to);
        }
    };
    if (column !== undefined) {
        const { kind: cells, ref } = column;
        for (let row = top; scan && row < end; row += 1) {
            const cell = cells[row] & KIND_MASK;
            const value = sought[cell];
            const found =
                cell === CellKind.Empty
                    ? blank
                    : !Number.isNaN(value) && holds(strings, column, row, cell, value, value);
            add(row - top + 1, cell === CellKind.Error ? workbook.error(ref[row]) : found ? equal : other);
        }
        // The lists are merged in the order of their rows, as no row is in two of them: the one whose next row
        // comes first is read up to the next row of any other.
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
            const step = kind === CellKind.Empty ? 2 : 1;
            let i = at[next];
            for (; i < list.length && list[i] < until; i += step) {
                const row = Math.max(list[i], top);
                // The rows of a number also list the text cells that read as it, which do not equal it.
                if ((cells[row] & KIND_MASK) !== kind) continue;
                add(row - top, other);
                if (kind === CellKind.Empty) add(Math.min(list[i + 1], end) - top, equal);
                else add(row - top + 1, kind === CellKind.Error ? workbook.error(ref[row]) : equal);
            }
            at[next] = i;
        }
    }
    add(held, other);
    add(rows, under);
    return arrayOf(rows, 1, items, items.length === rows ? null : Int32Array.from(ends));
}
