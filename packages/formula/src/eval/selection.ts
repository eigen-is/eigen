// One column of a sheet compared with one value, `column = key` or `column <> key`: the array of the answers,
// stored as an array stores a range, one element for every run of rows that answer the same. The rows that hold
// the key are read from the column's index, and no cell is compared. The cells are read instead, once, where the
// index has no answer: at its first ask, for a key a blank equals and in a column that holds an error. Both ways
// make the same array, so nothing that reads it depends on which one ran.

import type { Column } from '../store/column';
import { CellKind, KIND_MASK } from '../store/column';
import { ColumnIndex, firstFrom } from '../store/column-index';
import { CALC } from '../values/errors';
import { equal15 } from '../values/precision';
import { textKey } from '../values/text-order';
import type { ArrayValue, Reference, Scalar } from '../values/value';
import { arrayOf, heightOf, isError } from '../values/value';
import type { Evaluator } from './evaluator';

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
    const failed = isError(key) ? key : null;
    // What equals the key: a blank, a number, a text by the id of its key, and FALSE or TRUE as 0 or 1.
    const blank = key === null || key === 0 || key === '' || key === false;
    const numeric = typeof key === 'number' || key === null;
    const number = typeof key === 'number' ? key : 0;
    const text = typeof key === 'string' ? strings.find(textKey(key)) : key === null ? strings.find('') : -1;
    const boolean = typeof key === 'boolean' ? Number(key) : key === null ? 0 : -1;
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
    if (column !== undefined && (failed === null || (!keyFirst && column.errors > 0))) {
        const kind = numeric ? CellKind.Number : typeof key === 'string' ? CellKind.Text : CellKind.Boolean;
        const listed =
            blank || failed !== null || column.errors > 0
                ? null
                : ColumnIndex.rows(column, strings, kind, number, kind === CellKind.Text ? text : boolean);
        const { kind: kinds, num, ref } = column;
        if (listed !== null) {
            for (let i = firstFrom(listed, top); i < listed.length && listed[i] < top + held; i += 1) {
                const row = listed[i];
                // The rows of a number also list the text cells that read as it, which do not equal it.
                if ((kinds[row] & KIND_MASK) !== kind) continue;
                add(row - top, !equal);
                add(row - top + 1, equal);
            }
        } else {
            for (let row = top; row < top + held; row += 1) {
                const cell = kinds[row] & KIND_MASK;
                let answer: Scalar;
                if (cell === CellKind.Error) answer = workbook.error(ref[row]);
                else if (failed !== null) answer = failed;
                else if (cell === CellKind.Empty) answer = blank === equal;
                else if (cell === CellKind.Number) answer = (numeric && equal15(num[row], number)) === equal;
                else if (cell === CellKind.Text) answer = (strings.upper(ref[row]) === text) === equal;
                else answer = (ref[row] === boolean) === equal;
                add(row - top + 1, answer);
            }
        }
    }
    // Under the column's last cell the range holds blanks.
    add(rows, failed ?? blank === equal);
    if (!ctx.recalc.room(items.length)) return CALC;
    return arrayOf(rows, 1, items, items.length === rows ? null : Int32Array.from(ends));
}
