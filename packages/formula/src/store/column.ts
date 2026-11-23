// One column of one sheet: four parallel typed arrays over its rows, holding each cell's value and, for a formula,
// the id of its shape. A column ends at its last cell, is loaded at exactly its rows and grows to an eighth more
// than it needs. It counts its errors, its formulas still to compute and its cells on a loop, the last two for its
// sheet too, so a loop can skip a column or a sheet, and holds a row above which none is to compute, where a pass
// starts. The high bits of `kind` are the recalc's own flags, which move with the cell when rows do.

import type { Edit } from '../edit/map';
import { GRID_ROWS } from '../text/a1';
import type { ColumnIndex } from './column-index';

export const CellKind = { Empty: 0, Number: 1, Boolean: 2, Text: 3, Error: 4 } as const;

// A kind above the mask carries a flag. Above SETTLED the formula is to be computed or is being computed. LOOP
// says the cell is on a circular reference, and stays on a computed cell until it is computed again.
export const KIND_MASK = 15;
export const LOOP = 32;
export const SETTLED = 63;
export const RUNNING = 64;
export const DIRTY = 128;

// The fewest and the most spare rows a column gets when it grows.
const SLACK_MIN = 64;
const SLACK_MAX = 65_536;

// What a sheet counts over all its columns: the formulas still to compute and the cells on a loop.
type Flagged = { pending: number; loops: number };

export class Column {
    public kind: Uint8Array;
    // The number of a number cell, and 0 for every other kind.
    public num: Float64Array;
    // A text's id in the string table, an error's code, or 1 for TRUE.
    public ref: Int32Array;
    // 0 for a cell that holds no formula.
    public shape: Int32Array;
    // The rows in use. The arrays can be longer, and hold zeros past it.
    public length: number;
    public errors = 0;
    public pending = 0;
    public loops = 0;
    // A lower bound on the first pending row: whatever makes a row pending lowers it, and only the pass raises it.
    public settledAbove = 0;
    // Goes up when a cell of the column is written, moved or emptied.
    public version = 0;
    // What exact lookups keep of the column, true for one version of it.
    public index: ColumnIndex | null = null;
    private readonly sheet: Flagged;

    public constructor(length: number, sheet: Flagged) {
        this.sheet = sheet;
        this.kind = new Uint8Array(length);
        this.num = new Float64Array(length);
        this.ref = new Int32Array(length);
        this.shape = new Int32Array(length);
        this.length = length;
    }

    // Makes `row` a row of the column.
    public reach(row: number): void {
        if (row < this.length) return;
        if (row >= this.kind.length) this.resize(capacityFor(row + 1));
        this.length = row + 1;
    }

    // Writes a value and keeps the flags. False when the cell already held it.
    public put(row: number, kind: number, num: number, ref: number): boolean {
        const old = this.kind[row];
        const oldKind = old & KIND_MASK;
        if (oldKind === kind && this.num[row] === num && this.ref[row] === ref) return false;
        if (oldKind === CellKind.Error) this.errors -= 1;
        if (kind === CellKind.Error) this.errors += 1;
        this.kind[row] = old - oldKind + kind;
        this.num[row] = num;
        this.ref[row] = ref;
        this.version += 1;
        return true;
    }

    public setShape(row: number, shape: number): void {
        if (this.shape[row] === shape) return;
        this.shape[row] = shape;
        this.version += 1;
    }

    // Gives the formulas on the rows `top` to `bottom` another shape. The lookup index holds values, so it stays.
    public fillShape(top: number, bottom: number, shape: number): void {
        this.shape.fill(shape, top, bottom + 1);
    }

    public markDirty(row: number): void {
        if (this.kind[row] > SETTLED) return;
        this.kind[row] |= DIRTY;
        if (row < this.settledAbove) this.settledAbove = row;
        this.pending += 1;
        this.sheet.pending += 1;
    }

    // Says whether the cell is on a circular reference, and keeps the count of those cells.
    public setLoop(row: number, loop: boolean): void {
        const kind = this.kind[row];
        if (((kind & LOOP) !== 0) === loop) return;
        this.kind[row] = kind ^ LOOP;
        this.loops += loop ? 1 : -1;
        this.sheet.loops += loop ? 1 : -1;
    }

    // The cell holds nothing to compute: no formula any more, or one that keeps the value it was given.
    public settle(row: number): void {
        this.setLoop(row, false);
        if (this.kind[row] > SETTLED) {
            this.pending -= 1;
            this.sheet.pending -= 1;
        }
        this.kind[row] &= KIND_MASK;
    }

    // The formula of the cell was computed. Whether it is on a loop stays.
    public computed(row: number): void {
        this.kind[row] &= KIND_MASK | LOOP;
        this.pending -= 1;
        this.sheet.pending -= 1;
    }

    // Every span's rows are new and empty, and the rows from each on go down by the spans up to it, in one pass per
    // plane from the last row. They stay on the grid: an insert that would push a cell off it never reaches the store.
    public insertRows({ at, before }: Edit): void {
        let spans = 0;
        while (spans < at.length && at[spans] < this.length) spans += 1;
        if (spans === 0) return;
        const length = this.length + before[spans];
        if (length > this.kind.length) this.resize(capacityFor(length));
        for (const plane of [this.kind, this.num, this.ref, this.shape]) {
            let end = this.length;
            for (let span = spans - 1; span >= 0; span -= 1) {
                plane.copyWithin(at[span] + before[span + 1], at[span], end);
                for (let row = at[span] + before[span]; row < at[span] + before[span + 1]; row += 1) plane[row] = 0;
                end = at[span];
            }
        }
        this.length = length;
        this.version += 1;
    }

    // The rows after each span close up over it, in one pass per plane from the first span.
    public deleteRows({ at, before }: Edit): void {
        if (at[0] >= this.length) return;
        if (at[0] < this.settledAbove) this.settledAbove = at[0];
        let spans = 0;
        for (; spans < at.length && at[spans] < this.length; spans += 1) {
            this.tally(at[spans], Math.min(at[spans] + before[spans + 1] - before[spans], this.length), -1);
        }
        let length = at[0];
        for (const plane of [this.kind, this.num, this.ref, this.shape]) {
            length = at[0];
            for (let span = 0; span < spans; span += 1) {
                const from = Math.min(at[span] + before[span + 1] - before[span], this.length);
                const to = span + 1 < spans ? at[span + 1] : this.length;
                plane.copyWithin(length, from, to);
                length += to - from;
            }
            plane.fill(0, length, this.length);
        }
        this.length = length;
        this.trim();
        this.version += 1;
    }

    // Puts the `count` rows of `source` from `from` on at `to`, flags and all, and empties every row there that
    // the source does not reach. The source may be this column, and the rows may overlap.
    public take(source: Column | undefined, from: number, to: number, count: number): void {
        const supplied = source === undefined ? 0 : Math.max(0, Math.min(count, source.length - from));
        if (supplied === 0 && to >= this.length) return;
        this.tally(to, Math.min(to + count, this.length), -1);
        if (source !== undefined && supplied > 0) {
            this.reach(to + supplied - 1);
            this.kind.set(source.kind.subarray(from, from + supplied), to);
            this.num.set(source.num.subarray(from, from + supplied), to);
            this.ref.set(source.ref.subarray(from, from + supplied), to);
            this.shape.set(source.shape.subarray(from, from + supplied), to);
        }
        const end = Math.min(to + count, this.length);
        for (const plane of [this.kind, this.num, this.ref, this.shape]) plane.fill(0, to + supplied, end);
        if (to < this.settledAbove) this.settledAbove = to;
        this.tally(to, to + supplied, 1);
        this.trim();
        this.version += 1;
    }

    // Empties the rows from `from` up to `to`.
    public clearRows(from: number, to: number): void {
        const end = Math.min(to, this.length);
        if (from >= end) return;
        this.tally(from, end, -1);
        for (const plane of [this.kind, this.num, this.ref, this.shape]) plane.fill(0, from, end);
        this.version += 1;
        this.trim();
    }

    // Ends the column at its last cell that holds a value or a formula. Whoever empties a cell calls it, so what a
    // formula reads of a column never depends on what the column held before.
    public trim(): void {
        while (this.length > 0 && this.kind[this.length - 1] === 0 && this.shape[this.length - 1] === 0) {
            this.length -= 1;
        }
    }

    // Takes the rows from `from` up to `to` out of the counts before they leave the column, with -1, or into them
    // once they arrived, with 1.
    private tally(from: number, to: number, by: number): void {
        for (let row = from; row < to; row += 1) {
            const kind = this.kind[row];
            if ((kind & KIND_MASK) === CellKind.Error) this.errors += by;
            if (kind > SETTLED) {
                this.pending += by;
                this.sheet.pending += by;
            }
            if (kind & LOOP) {
                this.loops += by;
                this.sheet.loops += by;
            }
        }
    }

    private resize(capacity: number): void {
        const { kind, num, ref, shape } = this;
        this.kind = new Uint8Array(capacity);
        this.num = new Float64Array(capacity);
        this.ref = new Int32Array(capacity);
        this.shape = new Int32Array(capacity);
        this.kind.set(kind);
        this.num.set(num);
        this.ref.set(ref);
        this.shape.set(shape);
    }
}

// The rows to make room for in a column that grows to `length` rows: an eighth more, so that rows added one by one
// seldom move it and one added row never doubles it.
function capacityFor(length: number): number {
    return Math.min(GRID_ROWS, length + Math.min(SLACK_MAX, Math.max(SLACK_MIN, length >> 3)));
}
