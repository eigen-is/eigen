// Searching one row or one column of values for a key, as every lookup function does: for the key itself or a
// pattern, for the nearest value, or by halving when the values are taken to be sorted. An approximate search, such
// as VLOOKUP's, only halves where Excel also reads on cell by cell: on values not sorted so it differs, by choice.
// A key matches only values of its own kind, text in any case, and a blank never matches; XMATCH's bisection alone
// orders the kinds. A function gets a Vector, the cells of a sheet where they lie or an array, and a position from 0.

import type { Column } from '../store/column';
import { CellKind, KIND_MASK } from '../store/column';
import { ColumnIndex, firstFrom } from '../store/column-index';
import type { StringTable } from '../store/strings';
import type { Workbook } from '../store/workbook';
import { compareValues } from '../values/compare';
import type { FormulaError } from '../values/errors';
import { VALUE } from '../values/errors';
import { equal15 } from '../values/precision';
import { textKey } from '../values/text-order';
import type { Plain, Reference, Scalar, Value } from '../values/value';
import { bandOf, heightOf, isArray, isReference, widthOf } from '../values/value';
import type { Budget } from '../values/wildcard';
import { patternMatches, patternOf } from '../values/wildcard';
import type { Evaluator } from './evaluator';
import { Find } from './signature';

const NO_ITEMS: readonly (Scalar | Reference)[] = [];

// Where the values of a vector lie: the cells of a column from row `top` down, the cells of row `row` of these
// columns from column `left` on, or `items` from `start` in steps of `step`, with the runs of equal rows or
// columns an array keeps, null when each is one value.
type Place =
    | { readonly column: Column | null; readonly top: number }
    | { readonly columns: readonly Column[]; readonly row: number; readonly left: number }
    | {
          readonly items: ArrayLike<Scalar | Reference>;
          readonly start: number;
          readonly step: number;
          readonly ends: Int32Array | null;
      };

// One row or one column of a table, ready to be searched.
export class Vector {
    private readonly workbook: Workbook;
    // What a pattern spends when it walks a text again.
    private readonly budget: Budget;
    // The place, read into the fields its kind has.
    private readonly column: Column | null = null;
    private readonly line: readonly Column[] | null = null;
    private readonly row: number = 0;
    private readonly items: ArrayLike<Scalar | Reference> = NO_ITEMS;
    private readonly start: number = 0;
    private readonly step: number = 1;
    // How many values there are, and how many of them, counted from the first, can be other than blank.
    private readonly length: number;
    private readonly used: number;
    // How many of the values that can be other than blank are held, each for a run of equal values, and where each
    // run ends: null when each is one value. A search that visits every value looks at the held ones only.
    private readonly stored: number;
    private readonly ends: Int32Array | null = null;

    public constructor(ctx: Evaluator, place: Place, length: number, stored: number) {
        this.workbook = ctx.workbook;
        this.budget = ctx.recalc;
        if ('items' in place) {
            this.items = place.items;
            this.start = place.start;
            this.step = place.step;
            this.ends = place.ends;
        } else if ('columns' in place) {
            this.line = place.columns;
            this.row = place.row;
            this.start = place.left;
        } else {
            this.column = place.column;
            this.start = place.top;
        }
        this.length = length;
        this.stored = stored;
        this.used = stored === 0 ? 0 : (this.ends?.[stored - 1] ?? stored);
    }

    // The place of the key itself, a text key as a pattern, or of the last value at most the key among values taken
    // to be sorted upward, or of the key or else the last value above it among values taken to be sorted downward.
    public find(key: Plain, mode: Find): number {
        return mode === Find.Exact ? this.exact(key, true, false) : this.halve(key, mode === Find.AtLeast);
    }

    // XMATCH's own codes. `match`: 0 the key itself, -1 it or the next smaller value, 1 it or the next larger, 2 the
    // key as a pattern. `search`: 1 from the first value on, -1 from the last back, 2 or -2 a bisection up or down.
    public seek(key: Plain | null, match: number, search: number): number | FormulaError {
        if (match !== 0 && match !== -1 && match !== 1 && match !== 2) return VALUE;
        if (search === 1 || search === -1) {
            if (match === 0 || match === 2) return this.exact(key, match === 2, search < 0);
            return this.nearest(key ?? 0, match > 0, search < 0);
        }
        if ((search !== 2 && search !== -2) || match === 2) return VALUE;
        return this.bisect(key ?? 0, search < 0, match);
    }

    private valueAt(at: number): Scalar | Reference {
        return this.heldAt(bandOf(this.ends, at));
    }

    // The held value `at`, counted from the first held one.
    private heldAt(at: number): Scalar | Reference {
        const { column, line, start } = this;
        if (line !== null) return this.workbook.value(line[start + at], this.row);
        return column !== null ? this.workbook.value(column, start + at) : this.items[start + at * this.step];
    }

    // The position at which a search met a held value: the first of its run, or the last when it came from the end.
    private placeOf(at: number, reverse: boolean): number {
        const { ends } = this;
        if (ends === null || at < 0) return at;
        return reverse ? ends[at] - 1 : at === 0 ? 0 : ends[at - 1];
    }

    // The first value that equals the key, or the last one when `reverse`. With `wild` a text key is a pattern, and
    // a blank key finds a blank.
    private exact(key: Plain | null, wild: boolean, reverse: boolean): number {
        const { column, line, start, stored } = this;
        const step = reverse ? -1 : 1;
        const first = reverse ? stored - 1 : 0;
        const end = reverse ? -1 : stored;
        if (key === null) {
            if (reverse && this.length > this.used) return this.length - 1;
            for (let at = first; at !== end; at += step) {
                if (this.heldAt(at) === null) return this.placeOf(at, reverse);
            }
            return this.length > this.used ? this.used : -1;
        }
        let sought = key;
        if (typeof key === 'string') {
            sought = textKey(key);
            const pattern = wild ? patternOf(sought) : null;
            if (pattern !== null && pattern.literal === null) {
                for (let at = first; at !== end; at += step) {
                    const value = this.heldAt(at);
                    if (typeof value === 'string' && patternMatches(pattern, textKey(value), this.budget)) {
                        return this.placeOf(at, reverse);
                    }
                }
                return -1;
            }
            sought = pattern?.literal ?? sought;
        }
        if (column === null && line === null) {
            for (let at = first; at !== end; at += step) {
                if (against(this.heldAt(at), sought) === 0) return this.placeOf(at, reverse);
            }
            return -1;
        }
        const { strings } = this.workbook;
        const kind =
            typeof sought === 'number'
                ? CellKind.Number
                : typeof sought === 'string'
                  ? CellKind.Text
                  : CellKind.Boolean;
        const num = typeof sought === 'number' ? sought : 0;
        const ref = typeof sought === 'string' ? strings.find(sought) : sought === true ? 1 : 0;
        if (column === null) {
            for (let at = first; line !== null && at !== end; at += step) {
                if (holds(strings, line[start + at], this.row, kind, num, ref)) return at;
            }
            return -1;
        }
        const rows = ColumnIndex.rows(column, strings, kind, num, ref);
        if (rows !== null) {
            // The rows of a number also list the text cells that read as it, which no lookup takes.
            const from = reverse ? firstFrom(rows, start + stored) - 1 : firstFrom(rows, start);
            for (let i = from; i >= 0 && i < rows.length; i += step) {
                const row = rows[i];
                if (row < start || row >= start + stored) break;
                if ((column.kind[row] & KIND_MASK) === kind) return row - start;
            }
            return -1;
        }
        for (let row = start + first; row !== start + end; row += step) {
            if (holds(strings, column, row, kind, num, ref)) return row - start;
        }
        return -1;
    }

    // The value that equals the key, or else the nearest smaller one, or the nearest larger one with `larger`. Every
    // value is looked at, in order or from the last one back with `reverse`, and of equal candidates the first wins.
    private nearest(key: Plain, larger: boolean, reverse: boolean): number {
        const { stored } = this;
        const step = reverse ? -1 : 1;
        const end = reverse ? -1 : stored;
        let best = -1;
        let bestValue = key;
        for (let at = reverse ? stored - 1 : 0; at !== end; at += step) {
            const value = this.heldAt(at);
            if (typeof value === 'object' || typeof value !== typeof key) continue;
            const order = compareValues(value, key);
            if (order === 0) return this.placeOf(at, reverse);
            if (order > 0 !== larger) continue;
            const gain = compareValues(value, bestValue);
            if (best < 0 || (larger ? gain < 0 : gain > 0)) {
                best = at;
                bestValue = value;
            }
        }
        return this.placeOf(best, reverse);
    }

    // The last value at most the key among values taken to be sorted upward, or with `descending` the key, else the
    // last value above it, among values sorted downward. A probe at a value of another kind moves to one of the key's.
    private halve(key: Plain, descending: boolean): number {
        let low = 0;
        let high = this.used - 1;
        let hit = -1;
        let before = -1;
        while (low <= high) {
            const middle = (low + high) >> 1;
            let at = middle;
            let order = against(this.valueAt(at), key);
            while (Number.isNaN(order) && at < high) {
                at += 1;
                order = against(this.valueAt(at), key);
            }
            if (Number.isNaN(order)) at = middle;
            while (Number.isNaN(order) && at > low) {
                at -= 1;
                order = against(this.valueAt(at), key);
            }
            if (Number.isNaN(order)) break;
            if (descending ? order > 0 : order <= 0) {
                before = at;
                low = at + 1;
            } else {
                if (order === 0) hit = at;
                high = at - 1;
            }
        }
        return hit >= 0 ? hit : before;
    }

    // Bisection over values taken to be sorted in the one order of values, kinds and all, with an error and a
    // blank past every value. `mode` is seek's `match`.
    private bisect(key: Plain, descending: boolean, mode: number): number {
        let low = 0;
        let high = this.used - 1;
        let hit = -1;
        // The last value met that sorts ahead of where the key belongs, and the first that sorts past it.
        let before = -1;
        let after = -1;
        while (low <= high) {
            const middle = (low + high) >> 1;
            const value = this.valueAt(middle);
            const order = typeof value === 'object' ? 1 : compareValues(value, key);
            if (order === 0) hit = middle;
            else if (order < 0 !== descending) before = middle;
            else after = middle;
            if (order === 0 ? descending : order < 0 !== descending) low = middle + 1;
            else high = middle - 1;
        }
        if (hit >= 0 || mode === 0) return hit;
        return mode < 0 === descending ? after : before;
    }
}

// Column `index` of a range or an array when `down`, else row `index`. The formulas in it are computed first.
export function edge(ctx: Evaluator, range: Value, down: boolean, index: number): Vector {
    const { workbook } = ctx;
    // Outside the range there is nothing to search: a row or a column of it holds no cell that it does not name.
    if (index < 0 || index >= (down ? widthOf(range) : heightOf(range))) {
        return new Vector(ctx, { items: NO_ITEMS, start: 0, step: 1, ends: null }, 0, 0);
    }
    if (isReference(range) && down) {
        const left = range.left + index;
        ctx.recalc.settleArea({ ...range, left, right: left, next: null });
        const column = workbook.sheets[range.sheet].columns[left];
        const length = heightOf(range);
        // The blanks at the end of the range take no part, whatever cells the column holds below it.
        let used = column === undefined ? 0 : Math.max(0, Math.min(length, column.length - range.top));
        while (used > 0 && (column.kind[range.top + used - 1] & KIND_MASK) === CellKind.Empty) used -= 1;
        return new Vector(ctx, { column: column ?? null, top: range.top }, length, used);
    }
    if (isReference(range)) {
        const row = range.top + index;
        ctx.recalc.settleArea({ ...range, top: row, bottom: row, next: null });
        const { columns } = workbook.sheets[range.sheet];
        const length = widthOf(range);
        let used = Math.max(0, Math.min(length, columns.length - range.left));
        while (used > 0 && workbook.value(columns[range.left + used - 1], row) === null) used -= 1;
        return new Vector(ctx, { columns, row, left: range.left }, length, used);
    }
    if (!isArray(range)) return new Vector(ctx, { items: [range], start: 0, step: 1, ends: null }, 1, 1);
    const { items, width } = range;
    const start = down ? bandOf(range.columnEnds, index) : bandOf(range.rowEnds, index) * width;
    const step = down ? width : 1;
    // The blanks at the end never take part.
    let stored = down ? range.height : width;
    while (stored > 0 && items[start + (stored - 1) * step] === null) stored -= 1;
    const ends = down ? range.rowEnds : range.columnEnds;
    return new Vector(ctx, { items, start, step, ends }, down ? range.rows : range.columns, stored);
}

// Whether a cell holds the key: a value of its kind that equals it, a text by the id of its upper-cased form.
export function holds(
    strings: StringTable,
    column: Column,
    row: number,
    kind: number,
    num: number,
    ref: number,
): boolean {
    if (row >= column.length || (column.kind[row] & KIND_MASK) !== kind) return false;
    if (kind === CellKind.Number) return equal15(column.num[row], num);
    return kind === CellKind.Text ? strings.upper(column.ref[row]) === ref : column.ref[row] === ref;
}

// How a value sorts against the key, and NaN when it is of another kind.
function against(value: Scalar | Reference, key: Plain): number {
    return typeof value === 'object' || typeof value !== typeof key ? Number.NaN : compareValues(value, key);
}
