// The line keys of one axis of one sheet: the size of a row or column, whether a person set it, and whether the line
// is hidden. Most lines have none, so they are kept as runs of neighbouring lines with equal keys, and a line with no
// key is in no run. The workbook holds one list for a sheet's rows and one for its columns; its appliers write the
// keys of a line format and shift the runs when lines are inserted or deleted. Two runs side by side never hold equal
// keys, so equal sheets are equal lists.

import { firstPushed, keptSpans } from '@workspace/formula/text';
import type { LineAttrs, SheetContent, Span } from '@workspace/lib/sheets/ops';
import type { LineMap } from './record-lines';

type Run = { readonly first: number; last: number; readonly attrs: Readonly<LineAttrs> };

// The lines of a span with the keys they share, as a sheet's content lists them.
type LineRun = SheetContent['rows'][number];

const NO_KEYS: Readonly<LineAttrs> = Object.freeze({});
// Every line key once, in the order a run holds them: the mapped type fails the build on a key left out.
const LINE_KEY: { readonly [K in keyof LineAttrs]-?: K } = { size: 'size', custom: 'custom', hidden: 'hidden' };
export const LINE_KEYS = Object.values(LINE_KEY);

export class LineRuns {
    private runs: Run[] = [];

    // The runs of a snapshot, ascending, which may say in two runs what one holds or list lines with no key.
    public constructor(content: SheetContent['rows']) {
        for (const [[first, last], attrs] of content) append(this.runs, first, last, keysOf(attrs));
    }

    public at(line: number): Readonly<LineAttrs> {
        const run = this.search(line);
        return run < this.runs.length && this.runs[run].first <= line ? this.runs[run].attrs : NO_KEYS;
    }

    public content(): LineRun[] {
        return this.runs.map(({ first, last, attrs }) => [[first, last], attrs]);
    }

    // Sets and clears keys on every line of the spans, which ascend and share no line. Returns the keys those lines
    // held, the lines with no key included, in line order.
    public write(spans: readonly Span[], set: LineAttrs, clear: readonly (keyof LineAttrs)[]): LineRun[] {
        const before: LineRun[] = [];
        const next: Run[] = [];
        let line = 0;
        for (const span of spans) {
            for (const [[from, to], attrs] of this.tiles(line, span[0] - 1)) append(next, from, to, attrs);
            for (const tile of this.tiles(span[0], span[1])) {
                const attrs = { ...tile[1], ...set };
                for (const key of clear) delete attrs[key];
                append(next, tile[0][0], tile[0][1], keysOf(attrs));
                before.push(tile);
            }
            line = span[1] + 1;
        }
        for (const [[from, to], attrs] of this.tiles(line, this.runs.at(-1)?.last ?? -1)) append(next, from, to, attrs);
        this.runs = next;
        return before;
    }

    // Whether the insert would push a line with a key off the grid's end.
    public wouldPush({ axis }: LineMap): boolean {
        return (this.runs.at(-1)?.last ?? -1) >= firstPushed(axis);
    }

    // The new lines hold no key, nor do the lines that enter at the grid's end on a delete. Returns the keys of the
    // deleted lines, where they were. One pass over the runs takes them through every span.
    public lines({ axis, edit }: LineMap): LineRun[] {
        const { insert, spans } = edit;
        const { at, before } = axis;
        const held = this.runs;
        const removed: LineRun[] = [];
        this.runs = [];
        let span = 0;
        // How many spans start at or before the run, in the places before the edit.
        let passed = 0;
        for (const { first, last, attrs } of held) {
            while (span < spans.length && spans[span][1] < first) span += 1;
            for (let cut = span; !insert && cut < spans.length && spans[cut][0] <= last; cut += 1) {
                removed.push([[Math.max(first, spans[cut][0]), Math.min(last, spans[cut][1])], attrs]);
            }
            while (passed < at.length && at[passed] <= first) passed += 1;
            // A run that no span parts or cuts moves whole, by the lines of the spans before it.
            const whole =
                (passed === at.length || at[passed] > last) &&
                (insert || passed === 0 || first >= at[passed - 1] + before[passed] - before[passed - 1]);
            const shift = insert ? before[passed] : -before[passed];
            if (whole) append(this.runs, first + shift, last + shift, attrs);
            else for (const [start, end] of keptSpans(axis, first, last)) append(this.runs, start, end, attrs);
        }
        return removed;
    }

    // The lines `first` to `last`, cut where their keys change, the stretches with no key included.
    public *tiles(first: number, last: number): Generator<LineRun> {
        let line = first;
        for (let run = this.search(first); line <= last; run += 1) {
            const { first: start, last: end, attrs } = this.runs[run] ?? { first: last + 1, last, attrs: NO_KEYS };
            if (line < start) yield [[line, Math.min(start - 1, last)], NO_KEYS];
            if (start <= last) yield [[Math.max(start, line), Math.min(end, last)], attrs];
            line = end + 1;
        }
    }

    // The first run that ends at or after a line; the run count when none does.
    private search(line: number): number {
        let low = 0;
        let high = this.runs.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (this.runs[middle].last < line) low = middle + 1;
            else high = middle;
        }
        return low;
    }
}

// A run after every run of the list, joined to the last one when they touch and hold equal keys. Lines with no key
// make no run.
function append(runs: Run[], first: number, last: number, attrs: Readonly<LineAttrs>): void {
    if (attrs === NO_KEYS) return;
    const end = runs.at(-1);
    if (end && end.last + 1 === first && LINE_KEYS.every((key) => end.attrs[key] === attrs[key])) end.last = last;
    else runs.push({ first, last, attrs });
}

// The keys in one order and frozen, so a run's keys never change under whoever reads them.
function keysOf(attrs: LineAttrs): Readonly<LineAttrs> {
    const kept: LineAttrs = {};
    for (const key of LINE_KEYS) if (attrs[key] !== undefined) Object.assign(kept, { [key]: attrs[key] });
    return Object.keys(kept).length > 0 ? Object.freeze(kept) : NO_KEYS;
}

// Spans in line order with two that touch or share a line as one: the one form a line op lists its spans in.
export function joinedSpans(spans: readonly Span[]): Span[] {
    const joined: Span[] = [];
    for (const span of spans.toSorted((a, b) => a[0] - b[0])) {
        const end = joined.at(-1);
        if (end && end[1] + 1 >= span[0]) joined[joined.length - 1] = [end[0], Math.max(end[1], span[1])];
        else joined.push(span);
    }
    return joined;
}
