// The looks down the rows of one band of columns, as runs: from this row on, this look, until the next run or the
// grid's last row. A sheet's bands hold one list per band and reach every cell's look through it. The runs sit in one
// array of (start row, look id) pairs: a write lays the runs it reaches anew in one pass, and a read is a binary
// search. Two runs side by side never wear one look and a list of plain rows holds no run, so equal rows are always
// equal lists.

import type { Edit } from '@workspace/formula/text';
import { GRID_ROWS, spanEnd } from '@workspace/formula/text';
import type { Span } from '@workspace/lib/sheets/ops';

// The array of every list with no run: a plain band costs no array of its own.
const NO_PAIRS = new Int32Array(0);

// Runs a format lays anew, from `first` up to `after`, as the pairs `from` up to `to` of what it laid; the runs after
// them move by `shift`.
type Stretch = { first: number; after: number; from: number; to: number; shift: number };

export class RunList {
    private pairs = NO_PAIRS;
    private size = 0;

    // The list of the runs given as pairs in row order, which may say one look twice in a row; rows before the first
    // pair are plain.
    public static of(runs: readonly number[]): RunList {
        const list = new RunList();
        if (runs.length === 0) return list;
        const lead = runs[0] > 0 ? 2 : 0;
        list.pairs = new Int32Array(lead + runs.length);
        list.pairs.set(runs, lead);
        list.size = list.pairs.length / 2;
        list.join(1, list.size);
        return list;
    }

    public get count(): number {
        return this.size;
    }

    public startOf(run: number): number {
        return this.pairs[2 * run];
    }

    public lookOf(run: number): number {
        return this.pairs[2 * run + 1];
    }

    // The run that holds a row; a list with no run answers 0.
    public runAt(row: number): number {
        const { pairs } = this;
        let low = 0;
        let high = this.size;
        while (high - low > 1) {
            const middle = (low + high) >> 1;
            if (pairs[2 * middle] <= row) low = middle;
            else high = middle;
        }
        return low;
    }

    public lookAt(row: number): number {
        return this.size === 0 ? 0 : this.pairs[2 * this.runAt(row) + 1];
    }

    public equals(other: RunList): boolean {
        if (this.size !== other.size) return false;
        for (let i = 0; i < 2 * this.size; i += 1) {
            if (this.pairs[i] !== other.pairs[i]) return false;
        }
        return true;
    }

    // The first and the last row that wear another look than in `other`, or none.
    public unlike(other: RunList): Span | undefined {
        let first = -1;
        let end = 0;
        let run = 0;
        let otherRun = 0;
        for (let row = 0; row < GRID_ROWS; ) {
            const next = run + 1 < this.size ? this.startOf(run + 1) : GRID_ROWS;
            const otherNext = otherRun + 1 < other.size ? other.startOf(otherRun + 1) : GRID_ROWS;
            const look = this.size > 0 ? this.lookOf(run) : 0;
            const otherLook = other.size > 0 ? other.lookOf(otherRun) : 0;
            const after = Math.min(next, otherNext);
            if (look !== otherLook) {
                if (first < 0) first = row;
                end = after;
            }
            if (next === after) run += 1;
            if (otherNext === after) otherRun += 1;
            row = after;
        }
        return first < 0 ? undefined : [first, end - 1];
    }

    public clone(): RunList {
        const copy = new RunList();
        if (this.size === 0) return copy;
        copy.pairs = this.pairs.slice(0, 2 * this.size);
        copy.size = this.size;
        return copy;
    }

    // Every row of the spans, which ascend and share no row, wears `to` of its look and its span's place. One walk lays
    // anew the runs the spans reach, jumping from span to span, and the runs between them move whole, once.
    public format(rows: readonly Span[], to: (look: number, span: number) => number): void {
        const { size } = this;
        const stretches: Stretch[] = [];
        const laid: number[] = [];
        let shift = 0;
        let span = 0;
        let run = this.runAt(rows[0][0]);
        let first = run;
        // The look of the run before the next one laid: a run that wears it again is no run of its own.
        let worn = run > 0 ? this.lookOf(run - 1) : -1;
        let from = 0;
        while (span < rows.length) {
            // A list with no run is one plain run here.
            const look = size === 0 ? 0 : this.lookOf(run);
            const end = run + 1 < size ? this.startOf(run + 1) : GRID_ROWS;
            for (let row = size === 0 ? 0 : this.startOf(run); row < end; ) {
                while (span < rows.length && rows[span][1] < row) span += 1;
                const inside = span < rows.length && rows[span][0] <= row;
                const next = inside ? to(look, span) : look;
                if (next !== worn) laid.push(row, next);
                worn = next;
                row = Math.min(end, inside ? rows[span][1] + 1 : (rows[span]?.[0] ?? end));
            }
            run += 1;
            while (span < rows.length && rows[span][1] < end) span += 1;
            const next = span < rows.length ? this.runAt(rows[span][0]) : size;
            if (span < rows.length && next <= run) continue;
            let after = Math.min(run, size);
            if (after < size && this.lookOf(after) === worn) after += 1;
            shift += (laid.length - from) / 2 - (after - first);
            stretches.push({ first, after, from, to: laid.length, shift });
            from = laid.length;
            run = next;
            first = next;
            if (span < rows.length) worn = this.lookOf(next - 1);
        }
        if (2 * (size + shift) > this.pairs.length) {
            const grown = new Int32Array(Math.max(8, 4 * (size + shift)));
            grown.set(this.pairs.subarray(0, 2 * size));
            this.pairs = grown;
        }
        const { pairs } = this;
        // The runs after a stretch, up to the next one, move by its shift: those that move back first, in order,
        // then those that move on, from the last, so none is written over before it moved.
        const slide = (at: number) => {
            const { after, shift } = stretches[at];
            pairs.copyWithin(2 * (after + shift), 2 * after, 2 * (stretches[at + 1]?.first ?? size));
        };
        for (let at = 0; at < stretches.length; at += 1) if (stretches[at].shift < 0) slide(at);
        for (let at = stretches.length - 1; at >= 0; at -= 1) if (stretches[at].shift > 0) slide(at);
        // A stretch's pairs land where its first run went, moved by the stretches before it.
        let moved = 0;
        for (const stretch of stretches) {
            const into = 2 * (stretch.first + moved) - stretch.from;
            for (let k = stretch.from; k < stretch.to; k += 1) pairs[into + k] = laid[k];
            moved = stretch.shift;
        }
        this.size = size + shift;
        if (this.size === 1 && pairs[1] === 0) {
            this.pairs = NO_PAIRS;
            this.size = 0;
        }
    }

    // The new rows of each span wear the look of the row `like` names, or plain with none. An insert that pushes a run
    // off the grid was refused before, and runs and spans both ascend, so one walk takes every run through the spans.
    public insertRows({ at, before }: Edit, like: 'before' | 'after' | undefined): void {
        const { pairs } = this;
        // A run that starts on a pushed row stays for `after`, so it reaches up over the new rows.
        const stays = like === 'after' ? 1 : 0;
        let span = 0;
        for (let i = Math.max(1, this.runAt(at[0])); i < this.size; i += 1) {
            while (span < at.length && at[span] + stays <= pairs[2 * i]) span += 1;
            pairs[2 * i] += before[span];
        }
        if (like === undefined) {
            this.format(
                at.map((first, k): Span => [first + before[k], first + before[k + 1] - 1]),
                () => 0,
            );
        }
    }

    // The rows after each span close up over it, in one walk: a run starts at the first of its rows that stays and
    // is gone with none. The run of the last row that stays reaches the rows that enter at the grid's end.
    public deleteRows(edit: Edit): void {
        const { at, before } = edit;
        const { pairs, size } = this;
        let kept = this.runAt(at[0]);
        let span = 0;
        let run = kept;
        while (run < size) {
            const row = pairs[2 * run];
            while (span < at.length && spanEnd(edit, span) <= row) span += 1;
            // A start on a deleted row stands for the row after its span.
            const inside = span < at.length && at[span] <= row;
            const stays = inside ? spanEnd(edit, span) : row;
            if (stays >= GRID_ROWS) {
                run = size;
                break;
            }
            const start = stays - before[inside ? span + 1 : span];
            const look = pairs[2 * run + 1];
            if (kept > 0 && pairs[2 * kept - 2] === start) kept -= 1;
            if (kept === 0 || pairs[2 * kept - 1] !== look) {
                pairs[2 * kept] = start;
                pairs[2 * kept + 1] = look;
                kept += 1;
            }
            run += 1;
            // Once a run starts past the last span, those after it keep their neighbours and only move up.
            if (span === at.length) break;
        }
        pairs.copyWithin(2 * kept, 2 * run, 2 * size);
        this.size = kept + size - run;
        for (let moved = kept; moved < this.size; moved += 1) pairs[2 * moved] -= before[at.length];
        if (this.size === 0 || (this.size === 1 && pairs[1] === 0)) {
            this.pairs = NO_PAIRS;
            this.size = 0;
        }
    }

    // Drops each of the runs `low` to `high` that wears the look of the run before it, then the one plain run of a
    // list that is plain again.
    private join(low: number, high: number): void {
        const { pairs } = this;
        const end = Math.min(high + 1, this.size);
        let kept = Math.min(Math.max(1, low), end);
        for (let i = kept; i < end; i += 1) {
            if (pairs[2 * i + 1] === pairs[2 * kept - 1]) continue;
            pairs[2 * kept] = pairs[2 * i];
            pairs[2 * kept + 1] = pairs[2 * i + 1];
            kept += 1;
        }
        pairs.copyWithin(2 * kept, 2 * end, 2 * this.size);
        this.size -= end - kept;
        if (this.size === 1 && pairs[1] === 0) {
            this.pairs = NO_PAIRS;
            this.size = 0;
        }
    }
}
