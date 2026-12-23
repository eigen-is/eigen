// Where the looks of one sheet live. No cell stores a look: the columns are cut into bands, neighbouring columns
// that share one run list saying the look each row wears, so a formatted column is one band with one run and a
// formatted row one write to each band. Bands cover every column and a list every row, with no second layer of
// defaults. The workbook holds one per sheet for its appliers, and each write adds what it changed to the workbook's
// count. Neighbouring bands never hold equal lists, so equal sheets are equal arrays.

import { firstPushed, GRID_COLUMNS, GRID_ROWS, keptFrom, mapIndex } from '@workspace/formula/text';
import type { MoveOp, Rect, Span } from '@workspace/lib/sheets/ops';
import { movedBy, shiftOf } from '@workspace/lib/sheets/rect';
import type { LineMap } from './record-lines';
import { RunList } from './run-list';

// The columns from `first` up to the next band's first, or to the grid's last column.
type Band = { first: number; list: RunList };
// Lines of a reorder that land together: `length` lines from `from` on land from `to` on.
export type Stretch = { to: number; from: number; length: number };
// What a reorder writes over the columns c0 to c1: each span wears what its look brings.
type Pieces = { c0: number; c1: number; spans: Span[]; looks: number[] };

const asId = (look: number) => look;

// A rectangle of cells that wear one look, by its id or as it is, every bound inclusive.
export type LookSpan<L = number> = {
    readonly c0: number;
    readonly c1: number;
    readonly r0: number;
    readonly r1: number;
    readonly look: L;
};

export class Bands {
    private readonly bands: Band[] = [{ first: 0, list: new RunList() }];

    // From a snapshot's flat bands (first column, n, n pairs of start row and look index i: `looks[i - 1]`, 0 plain),
    // equal neighbours joined. `held` counts every sheet's runs and bands, and each write here adds what it changed.
    public constructor(
        flat: ArrayLike<number>,
        looks: readonly number[],
        private readonly held: { runs: number; bands: number },
    ) {
        const ids = [0, ...looks];
        for (let at = 0; at < flat.length; at += 2 + 2 * flat[at + 1]) {
            const runs: number[] = [];
            for (let i = at + 2; i < at + 2 + 2 * flat[at + 1]; i += 2) runs.push(flat[i], ids[flat[i + 1]]);
            const list = RunList.of(runs);
            const last = this.bands[this.bands.length - 1];
            if (flat[at] === 0) last.list = list;
            else if (!last.list.equals(list)) this.bands.push({ first: flat[at], list });
        }
        const { runs, bands } = this.weight();
        held.runs += runs;
        held.bands += bands;
    }

    public look(row: number, column: number): number {
        return this.bands[this.bandAt(column)].list.lookAt(row);
    }

    // The spans that tile a rectangle, plain ones included, in column order then row order, each with its look's id
    // or what `read` makes of it.
    public spans(rect: Rect): Generator<LookSpan>;
    public spans<L>(rect: Rect, read: (look: number) => L): Generator<LookSpan<L>>;
    public *spans([top, left, bottom, right]: Rect, read = asId): Generator<LookSpan<unknown>> {
        const { bands } = this;
        for (let b = this.bandAt(left); b < bands.length && bands[b].first <= right; b += 1) {
            yield* this.under(b, top, left, bottom, right, read);
        }
    }

    // The cells that wear another look here than in `other`, whose ids are of the same table: per stretch of columns the
    // rows from the first that differs to the last.
    public unlike(other: Bands): Rect[] {
        const rects: Rect[] = [];
        const firsts = new Set([...this.bands, ...other.bands].map(({ first }) => first));
        const starts = [...firsts].sort((a, b) => a - b);
        for (const [at, first] of starts.entries()) {
            const list = this.bands[this.bandAt(first)].list;
            const rows = list.unlike(other.bands[other.bandAt(first)].list);
            if (rows) rects.push([rows[0], first, rows[1], (starts[at + 1] ?? GRID_COLUMNS) - 1]);
        }
        return rects;
    }

    // How many spans tile a rectangle: what a write over it reads.
    public tiles([top, left, bottom, right]: Rect): number {
        const { bands } = this;
        let tiles = 0;
        for (let b = this.bandAt(left); b < bands.length && bands[b].first <= right; b += 1) {
            const { list } = bands[b];
            tiles += list.runAt(bottom) - list.runAt(top) + 1;
        }
        return tiles;
    }

    // The styled part of the used range. A run or band that reaches the grid's end counts only up to where it starts,
    // and a plain one not at all; -1 where nothing is styled.
    public extent(): { lastRow: number; lastColumn: number } {
        let lastRow = -1;
        for (const { list } of this.bands) {
            if (list.count === 0) continue;
            const start = list.startOf(list.count - 1);
            lastRow = Math.max(lastRow, list.lookOf(list.count - 1) === 0 ? start - 1 : start);
        }
        const last = this.bands[this.bands.length - 1];
        return { lastRow, lastColumn: last.list.count === 0 ? last.first - 1 : last.first };
    }

    // What the limit on formats counts of this sheet, walked: the workbook's count is kept as the bands are written.
    public weight(): { runs: number; bands: number } {
        let runs = 0;
        for (const { list } of this.bands) runs += list.count;
        return { runs, bands: this.bands.length };
    }

    // The most that writes over these spans of columns can add, in any order and when only some land. A write copies
    // the runs of the band it cuts at each end, then adds at most three runs to each band the cuts leave in its columns.
    public growth(writes: readonly Span[]): { runs: number; bands: number } {
        const { bands } = this;
        let runs = 0;
        const cuts = new Set<number>();
        for (const [c0, c1] of writes) {
            for (const column of [c0, c1 + 1]) {
                const band = bands[this.bandAt(column)];
                if (column >= GRID_COLUMNS || band.first === column || cuts.has(column)) continue;
                cuts.add(column);
                runs += band.list.count;
            }
        }
        const sorted = [...cuts].sort((a, b) => a - b);
        // How many cuts lie at or before a column.
        const cutsTo = (column: number) => {
            let low = 0;
            let high = sorted.length;
            while (low < high) {
                const middle = (low + high) >> 1;
                if (sorted[middle] <= column) low = middle + 1;
                else high = middle;
            }
            return low;
        };
        for (const [c0, c1] of writes) {
            runs += 3 * (this.bandAt(c1) - this.bandAt(c0) + 1 + cutsTo(c1) - cutsTo(c0));
        }
        return { runs, bands: cuts.size };
    }

    // The flat form of the constructor, with the look ids it names in order of first use, walking bands then runs.
    public content(): { looks: number[]; bands: number[] } {
        const looks: number[] = [];
        const indexes = new Map([[0, 0]]);
        const bands: number[] = [];
        for (const { first, list } of this.bands) {
            bands.push(first, list.count);
            for (let i = 0; i < list.count; i += 1) {
                const look = list.lookOf(i);
                let index = indexes.get(look);
                if (index === undefined) {
                    index = looks.push(look);
                    indexes.set(look, index);
                }
                bands.push(list.startOf(i), index);
            }
        }
        return { looks, bands };
    }

    // Every cell of the rectangles, which span the same columns, ascend and share no cell, wears `to` of the look it
    // wore. Returns the spans whose look changed. A band is cut and its list laid only where a look changes.
    public write(rects: readonly Rect[], to: (look: number) => number): LookSpan[] {
        const { bands } = this;
        const [, left, , right] = rects[0];
        const rows = rects.map(([top, , bottom]): Span => [top, bottom]);
        const replaced: LookSpan[] = [];
        let wrote = false;
        let b = this.bandAt(left);
        for (; b < bands.length && bands[b].first <= right; b += 1) {
            const before = replaced.length;
            for (const [top, bottom] of rows) {
                for (const span of this.under(b, top, left, bottom, right, asId)) {
                    if (to(span.look) !== span.look) replaced.push(span);
                }
            }
            const writes = replaced.length > before;
            if (writes) {
                const { c0, c1 } = replaced[before];
                this.split(c1 + 1);
                b = this.split(c0);
                this.rewrite(bands[b].list, (list) => list.format(rows, to));
            }
            // A band joins the one before it when either was written.
            if (writes || wrote) b -= this.join(b, b);
            wrote = writes;
        }
        if (wrote) this.join(b, b);
        return replaced;
    }

    // The block leaves `source`, plain where it was, and lands here over what it returns: the spans it covered, as
    // they were before the move. Look ids are the workbook's, so a block crosses sheets as it is.
    public move(op: MoveOp, source: Bands): LookSpan[] {
        const [rowShift, columnShift] = shiftOf(op);
        const covered = [...this.spans(movedBy(op, op.from))];
        const spans = [...source.spans(op.from)];
        source.write([op.from], () => 0);
        let at = 0;
        while (at < spans.length) {
            // The spans of one band stand together: one cut of the columns writes them all, in one pass.
            const { c0, c1 } = spans[at];
            const first = at;
            while (at < spans.length && spans[at].c0 === c0) at += 1;
            const rows = spans.slice(first, at).map(({ r0, r1 }): Span => [r0 + rowShift, r1 + rowShift]);
            this.each(c0 + columnShift, c1 + columnShift, (list) => list.format(rows, (_, i) => spans[first + i].look));
        }
        return covered;
    }

    // The lines of a rectangle in a new order, every cell wearing `wear` of the look it brings and the one it lands
    // on. A band with one look over the rows keeps it in a reorder of rows; a column landing in its own band, its list.
    public reorder(
        [top, left, bottom, right]: Rect,
        rows: boolean,
        stretches: readonly Stretch[],
        wear: (moved: number, kept: number) => number,
    ): void {
        const { bands } = this;
        // Every list is read before the first write.
        const writes: Pieces[] = [];
        if (rows) {
            for (let b = this.bandAt(left); b < bands.length && bands[b].first <= right; b += 1) {
                const { first, list } = bands[b];
                if (list.runAt(top) === list.runAt(bottom)) continue;
                const write: Pieces = { c0: Math.max(left, first), c1: right, spans: [], looks: [] };
                if (b + 1 < bands.length) write.c1 = Math.min(right, bands[b + 1].first - 1);
                for (const { to, from, length } of stretches) {
                    if (to !== from) piecesOf(list, from, from + length - 1, to - from, write);
                }
                writes.push(write);
            }
        } else {
            for (const { to, from, length } of stretches) {
                for (let at = 0; at < length && to !== from; at += 1) {
                    const source = this.bandAt(from + at);
                    if (source === this.bandAt(to + at)) continue;
                    const write: Pieces = { c0: to + at, c1: to + at, spans: [], looks: [] };
                    piecesOf(bands[source].list, top, bottom, 0, write);
                    writes.push(write);
                }
            }
        }
        for (const { c0, c1, spans, looks } of writes) {
            this.each(c0, c1, (list) => list.format(spans, (kept, at) => wear(looks[at], kept)));
        }
    }

    // The most a reorder can add to the runs and bands: per list it writes, the runs it reads there and lands on, one
    // for each stretch it lands, and the copies a cut of the bands makes at the rectangle's edges.
    public reorderGrowth(rect: Rect, rows: boolean, stretches: readonly Stretch[]): { runs: number; bands: number } {
        const [top, left, bottom, right] = rect;
        const { bands } = this;
        const runsIn = (list: RunList) => list.runAt(bottom) - list.runAt(top) + 1;
        if (rows) {
            const { runs, bands: cut } = this.growth([[left, right]]);
            let more = runs;
            for (let b = this.bandAt(left); b < bands.length && bands[b].first <= right; b += 1) {
                const { list } = bands[b];
                if (runsIn(list) > 1) more += 2 * runsIn(list) + stretches.length;
            }
            return { runs: more, bands: cut };
        }
        const columns: Span[] = [];
        let runs = 0;
        for (const { to, from, length } of stretches) {
            if (to === from) continue;
            columns.push([to, to + length - 1]);
            for (let at = 0; at < length; at += 1) {
                runs += runsIn(bands[this.bandAt(from + at)].list) + runsIn(bands[this.bandAt(to + at)].list);
            }
        }
        const growth = this.growth(columns);
        return { runs: runs + growth.runs, bands: growth.bands + 2 * columns.length };
    }

    // Whether the insert would push off the grid's end a line that does not wear the look of the last line that
    // stays, or of plain when none stays. Such an insert has no delete that undoes it.
    public wouldPush({ rows, axis }: LineMap): boolean {
        const pushed = firstPushed(axis);
        if (rows) return this.bands.some(({ list }) => list.count > 0 && list.startOf(list.count - 1) >= pushed);
        const last = this.bands[this.bands.length - 1];
        return last.first >= pushed && (last.first > 0 || last.list.count > 0);
    }

    // The new lines of each span wear the look of the line `like` names, or plain with none; lines that enter at the
    // grid's end on a delete, the look of the last line that stays. Returns the deleted spans, in column order.
    public lines({ rows, axis, edit }: LineMap): LookSpan[] {
        const { bands } = this;
        const { insert, spans, like } = edit;
        if (insert) {
            if (rows) for (const band of bands) this.rewrite(band.list, (list) => list.insertRows(axis, like));
            else {
                // Beside the column they are like, the new columns only widen its band.
                for (let i = bands.length - 1; i > 0 && bands[i].first >= axis.at[0]; i -= 1) {
                    const { first } = bands[i];
                    bands[i].first = like === 'after' ? mapIndex(axis, first - 1) + 1 : mapIndex(axis, first);
                }
                if (like === undefined) {
                    for (const [first, last] of spans) {
                        this.each(first, last, (list) => list.format([[0, GRID_ROWS - 1]], () => 0));
                    }
                }
            }
            return [];
        }
        const removed: LookSpan[] = [];
        if (rows) {
            // Band by band, the spans down each: one band's runs are walked once for all of them.
            for (let b = 0; b < bands.length; b += 1) {
                for (const [first, last] of spans) {
                    for (const span of this.under(b, first, 0, last, GRID_COLUMNS - 1, asId)) removed.push(span);
                }
                this.rewrite(bands[b].list, (list) => list.deleteRows(axis));
            }
            this.join(1, bands.length - 1);
            return removed;
        }
        for (const [first, last] of spans) {
            for (const span of this.spans([0, first, GRID_ROWS - 1, last])) removed.push(span);
        }
        // A band starts at the first of its columns that stays, and is gone with none.
        const held = bands.splice(0);
        for (const band of held) {
            const first = keptFrom(axis, band.first);
            const start = first < GRID_COLUMNS ? mapIndex(axis, first) : GRID_COLUMNS;
            const before = bands[bands.length - 1];
            if (start === GRID_COLUMNS || before?.first === start) {
                const gone = start === GRID_COLUMNS ? band : bands.splice(-1, 1, { ...band, first: start })[0];
                this.held.runs -= gone.list.count;
                this.held.bands -= 1;
            } else bands.push({ ...band, first: start });
        }
        if (bands.length === 0) {
            bands.push({ first: 0, list: new RunList() });
            this.held.bands += 1;
        }
        this.join(1, bands.length - 1);
        return removed;
    }

    private bandAt(column: number): number {
        const { bands } = this;
        let low = 0;
        let high = bands.length;
        while (high - low > 1) {
            const middle = (low + high) >> 1;
            if (bands[middle].first <= column) low = middle;
            else high = middle;
        }
        return low;
    }

    // The spans of one band that tile the part of a rectangle in its columns, rows down, a list with no run as one.
    private *under<L>(
        b: number,
        top: number,
        left: number,
        bottom: number,
        right: number,
        read: (look: number) => L,
    ): Generator<LookSpan<L>> {
        const { bands } = this;
        const { first, list } = bands[b];
        const c0 = Math.max(left, first);
        const c1 = Math.min(right, (b + 1 < bands.length ? bands[b + 1].first : GRID_COLUMNS) - 1);
        if (list.count === 0) yield { c0, c1, r0: top, r1: bottom, look: read(0) };
        for (let i = list.runAt(top); i < list.count && list.startOf(i) <= bottom; i += 1) {
            const end = i + 1 < list.count ? list.startOf(i + 1) : GRID_ROWS;
            const r1 = Math.min(bottom, end - 1);
            yield { c0, c1, r0: Math.max(top, list.startOf(i)), r1, look: read(list.lookOf(i)) };
        }
    }

    // Writes one list and adds the runs it gained or lost to the workbook's count.
    private rewrite(list: RunList, write: (list: RunList) => void): void {
        const before = list.count;
        write(list);
        this.held.runs += list.count - before;
    }

    // Writes the list of each band of the columns c0 to c1, cut at both ends first, then joins what became equal.
    private each(c0: number, c1: number, write: (list: RunList) => void): void {
        const low = this.split(c0);
        const high = this.split(c1 + 1);
        for (let i = low; i < high; i += 1) this.rewrite(this.bands[i].list, write);
        this.join(low, high);
    }

    // The band that starts at `column`, cut from the band that holds the column when none does; the band count for
    // the column past the grid.
    private split(column: number): number {
        if (column >= GRID_COLUMNS) return this.bands.length;
        const at = this.bandAt(column);
        const { first, list } = this.bands[at];
        if (first === column) return at;
        this.bands.splice(at + 1, 0, { first: column, list: list.clone() });
        this.held.runs += list.count;
        this.held.bands += 1;
        return at + 1;
    }

    // Drops each of the bands `low` to `high` that holds the list of the band before it, and says how many.
    private join(low: number, high: number): number {
        const { bands } = this;
        const end = Math.min(high + 1, bands.length);
        let kept = Math.max(1, low);
        for (let i = kept; i < end; i += 1) {
            if (bands[i].list.equals(bands[kept - 1].list)) {
                this.held.runs -= bands[i].list.count;
                continue;
            }
            bands[kept] = bands[i];
            kept += 1;
        }
        const dropped = Math.max(0, end - kept);
        bands.splice(kept, dropped);
        this.held.bands -= dropped;
        return dropped;
    }
}

// The runs of `list` over the rows `first` to `last`, each as a span `shift` rows on with its look, a list with no run
// as one plain span.
function piecesOf(list: RunList, first: number, last: number, shift: number, { spans, looks }: Pieces): void {
    if (list.count === 0) {
        spans.push([first + shift, last + shift]);
        looks.push(0);
        return;
    }
    for (let run = list.runAt(first); run < list.count && list.startOf(run) <= last; run += 1) {
        const end = run + 1 < list.count ? list.startOf(run + 1) - 1 : GRID_ROWS - 1;
        spans.push([Math.max(first, list.startOf(run)) + shift, Math.min(last, end) + shift]);
        looks.push(list.lookOf(run));
    }
}
