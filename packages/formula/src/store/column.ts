// One column of one sheet: four parallel typed arrays over its rows, holding each cell's value and, for a formula,
// the id of its shape. A column ends at its last cell, is loaded at exactly its rows and grows to an eighth more
// than it needs. It counts its errors, and for its sheet too its formulas still to compute, so a walk can skip a
// column or a sheet, and the characters of its texts, the host's apart from those a pass computed, which the workbook
// bounds. It keeps the spans of rows that may hold a formula to compute, which a pass and the read of an area walk.

import type { Edit } from '../edit/map';
import { mapSpan, spanEnd } from '../edit/map';
import { GRID_ROWS } from '../text/a1';
import type { ShapeTable } from '../text/shapes';
import type { ColumnIndex } from './column-index';
import type { StringTable } from './strings';

export const CellKind = { Empty: 0, Number: 1, Boolean: 2, Text: 3, Error: 4 } as const;

// A kind above the mask carries a flag. Above SETTLED the formula is to be computed or is being computed. LOOP
// says a cell in progress is on a circular reference, and goes once it is computed.
export const KIND_MASK = 15;
export const LOOP = 32;
export const SETTLED = 63;
export const RUNNING = 64;
export const DIRTY = 128;

// The fewest and the most spare rows a column gets when it grows.
const SLACK_MIN = 64;
const SLACK_MAX = 65_536;

// The most spans a column keeps its pending rows in. With all in use no span is parted and a row outside them joins
// the span below it: the spans hold more rows that are not pending, and a walk reads the flag of each. Of 16, 64,
// 128 and 512, 128 is the fewest that reads no flag between 100 stacked tables with a pending subtotal between each.
const SPANS = 128;

// The characters of text cells hold: the host's, typed or a kept formula's value, which batches and snapshots carry
// and so is the same on every reader, and the text a pass computed, which depends on when a reader computed.
export type TextWeight = { host: number; computed: number };

// What a sheet counts over all its columns: the formulas still to compute, and the characters of their texts in the
// count its workbook keeps, with the tables those texts and the formulas are in.
type Counts = {
    pending: number;
    totals: TextWeight;
    readonly strings: StringTable;
    readonly shapes: ShapeTable;
};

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
    // The characters of the texts its cells hold, the host's and those a pass computed.
    public hostText = 0;
    public computedText = 0;
    // Goes up when a cell of the column is written, moved or emptied.
    public version = 0;
    // What exact lookups keep of the column, true for one version of it.
    public index: ColumnIndex | null = null;
    // Spans of rows in row order, each its first row and the row after its last, no two touching: every pending row
    // is in one. Whatever makes a row pending adds it, and a walk takes out the rows it finds not pending.
    private readonly flagged: number[] = [];
    private readonly sheet: Counts;

    public constructor(length: number, sheet: Counts) {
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
        this.weigh(row, -1);
        this.kind[row] = old - oldKind + kind;
        this.num[row] = num;
        this.ref[row] = ref;
        this.weigh(row, 1);
        this.version += 1;
        return true;
    }

    public setShape(row: number, shape: number): void {
        if (this.shape[row] === shape) return;
        this.weigh(row, -1);
        this.shape[row] = shape;
        this.weigh(row, 1);
        this.version += 1;
    }

    // Gives the formulas on the rows `top` to `bottom` another shape. The lookup index holds values, so it stays, and
    // so does the weight of their texts: an edit keeps the sheet of every reference, so a kept formula stays kept.
    public fillShape(top: number, bottom: number, shape: number): void {
        this.shape.fill(shape, top, bottom + 1);
    }

    // Flags the formulas of the rows `top` to `bottom` that are not flagged yet, as one span.
    public flagRows(top: number, bottom: number): void {
        const { kind } = this;
        let count = 0;
        for (let row = top; row <= bottom; row += 1) {
            if (kind[row] > SETTLED) continue;
            kind[row] |= DIRTY;
            count += 1;
        }
        if (count === 0) return;
        this.pending += count;
        this.sheet.pending += count;
        this.flag(top, bottom + 1, count);
    }

    // The cell holds nothing to compute: no formula any more, or one that keeps the value it was given.
    public settle(row: number): void {
        if (this.kind[row] > SETTLED) {
            this.pending -= 1;
            this.sheet.pending -= 1;
        }
        this.kind[row] &= KIND_MASK;
    }

    // The formula of the cell was computed.
    public computed(row: number): void {
        this.kind[row] &= KIND_MASK;
        this.pending -= 1;
        this.sheet.pending -= 1;
    }

    // Every span's rows are new and empty, and the rows from each on go down by the spans up to it, in one pass per
    // plane from the last row. They stay on the grid: an insert that would push a cell off it never reaches the store.
    public insertRows(edit: Edit): void {
        const { at, before } = edit;
        let spans = 0;
        while (spans < at.length && at[spans] < this.length) spans += 1;
        if (spans === 0) return;
        this.shift(edit);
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

    // The rows after each span close up over it, in one pass from the first span.
    public deleteRows(edit: Edit): void {
        const { at } = edit;
        if (at[0] >= this.length) return;
        this.shift(edit);
        const planes = [this.kind, this.num, this.ref, this.shape];
        let length = at[0];
        for (let span = 0; span < at.length && at[span] < this.length; span += 1) {
            const from = Math.min(spanEnd(edit, span), this.length);
            const to = span + 1 < at.length ? Math.min(at[span + 1], this.length) : this.length;
            this.tally(at[span], from, -1);
            for (const plane of planes) plane.copyWithin(length, from, to);
            length += to - from;
        }
        for (const plane of planes) plane.fill(0, length, this.length);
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
        const pending = this.pending;
        this.tally(to, to + supplied, 1);
        if (this.pending > pending) this.flag(to, to + supplied, this.pending - pending);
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

    // The first pending row from `from` up to `end`, or `end` when there is none. The rows it passes are not pending
    // and leave the spans, so no later walk reads them.
    public pendingFrom(from: number, end: number): number {
        if (this.pending === 0 || from >= end) return end;
        const { flagged, kind } = this;
        // A pass walks from the top of the column, so most often the first span is the one.
        let at = flagged[1] > from ? 0 : this.spanAt(from);
        while (at < flagged.length && flagged[at] < end) {
            const first = flagged[at];
            const after = flagged[at + 1];
            const top = Math.max(from, first);
            const bottom = Math.min(end, after);
            let row = top;
            while (row < bottom && kind[row] <= SETTLED) row += 1;
            if (top === first) {
                if (row === after) flagged.splice(at, 2);
                else flagged[at] = row;
            } else if (row === after) {
                flagged[at + 1] = top;
                at += 2;
            } else if (row > top && flagged.length < 2 * SPANS) {
                flagged.splice(at + 1, 0, top, row);
                at += 2;
            }
            if (row < bottom || bottom === end) return row;
        }
        return end;
    }

    // The row after the last of the span that holds `row`, or of the first span below it, or 0 with none: the walk of
    // a pass steps through the span by the flags.
    public spanEnd(row: number): number {
        return this.flagged[this.spanAt(row) + 1] ?? 0;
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
            this.weigh(row, by);
        }
    }

    // Takes the text of a row out of the weight, with -1, or into it, with 1.
    private weigh(row: number, by: number): void {
        if ((this.kind[row] & KIND_MASK) !== CellKind.Text) return;
        const { strings, totals } = this.sheet;
        const characters = by * strings.length(this.ref[row]);
        if (this.hosts(this.shape[row])) {
            this.hostText += characters;
            totals.host += characters;
        } else {
            this.computedText += characters;
            totals.computed += characters;
        }
    }

    // Whether a cell of the shape holds the host's text, which no pass writes: it holds no formula, or one it keeps.
    private hosts(shape: number): boolean {
        return shape === 0 || this.sheet.shapes.shape(shape).kept;
    }

    // The place in `flagged` of the first span that ends after `row`.
    private spanAt(row: number): number {
        const { flagged } = this;
        let low = 0;
        let high = flagged.length >> 1;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (flagged[2 * middle + 1] <= row) low = middle + 1;
            else high = middle;
        }
        return 2 * low;
    }

    // Puts the rows from `top` up to `bottom`, `count` of them just made pending, in the spans, as one span with
    // those they touch.
    private flag(top: number, bottom: number, count: number): void {
        const { flagged } = this;
        // With no other cell pending the spans are those of rows since computed.
        if (this.pending === count) flagged.length = 0;
        const last = flagged.length - 1;
        // Rows are most often flagged down a column: on from the last span, or below every span.
        if (last > 0 && flagged[last] === top) {
            flagged[last] = bottom;
            return;
        }
        const at = last > 0 && flagged[last] < top ? flagged.length : this.spanAt(top - 1);
        if (at < flagged.length && flagged[at] <= bottom) {
            let next = at + 2;
            while (next < flagged.length && flagged[next] <= bottom) next += 2;
            flagged[at] = Math.min(flagged[at], top);
            flagged[at + 1] = Math.max(flagged[next - 1], bottom);
            flagged.splice(at + 2, next - at - 2);
        } else if (flagged.length < 2 * SPANS) flagged.splice(at, 0, top, bottom);
        else if (at < flagged.length) flagged[at] = top;
        else flagged[at - 1] = bottom;
    }

    // Moves the spans with their rows through an insert or a delete of rows. A delete can leave two spans touching.
    private shift(edit: Edit): void {
        const { flagged } = this;
        const span = { start: 0, end: 0 };
        let kept = 0;
        for (let i = 0; i < flagged.length; i += 2) {
            if (!mapSpan(edit, flagged[i], flagged[i + 1] - 1, span)) continue;
            if (kept > 0 && flagged[kept - 1] === span.start) flagged[kept - 1] = span.end + 1;
            else {
                flagged[kept] = span.start;
                flagged[kept + 1] = span.end + 1;
                kept += 2;
            }
        }
        flagged.length = kept;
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
