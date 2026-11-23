// Where a row or column index goes when rows or columns are inserted or deleted, the one rule for everything that
// holds such an index, such as a formula's references and the ranges of merges and charts. One edit holds many spans
// of lines, such as every row a filter shows, and maps an index through all of them at once: the result is that of
// the spans deleted one by one from the last, or inserted one by one from the first.
// Both maps are blind to the axis, so the caller picks rows or columns and builds one edit for them. A span is never
// mapped as two single indices, because its ends clamp where a lone index would be gone.

// Spans of lines deleted, or inserted so that they are the new lines, on an axis that holds `lines` lines. The spans
// ascend and no two touch. `at` says each span in the places before the edit: the first line a delete takes, or the
// line an insert pushes on. `before` counts the lines of the spans before each one, and of all of them at its end.
export type Edit = {
    readonly insert: boolean;
    readonly lines: number;
    readonly at: readonly number[];
    readonly before: readonly number[];
};

// The caller's own, written by mapSpan, so that mapping a span allocates nothing.
export type Span = { start: number; end: number };

export const GONE = -1;

export function editOf(
    insert: boolean,
    spans: readonly (readonly [first: number, last: number])[],
    lines: number,
): Edit {
    const at: number[] = [];
    const before = [0];
    let total = 0;
    for (const [first, last] of spans) {
        at.push(insert ? first - total : first);
        total += last - first + 1;
        before.push(total);
    }
    return { insert, lines, at, before };
}

// How many spans start at or before line `i`, in the places before the edit.
export function spansUpTo({ at }: Edit, i: number): number {
    let low = 0;
    let high = at.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (at[middle] <= i) low = middle + 1;
        else high = middle;
    }
    return low;
}

// The first line an insert pushes past the last line of the axis: from it on all are gone. No span before the last
// one pushes a line off that the last one leaves, as every span lies on the axis.
export function firstPushed({ lines, at, before }: Edit): number {
    return Math.max(at[at.length - 1], lines - before[at.length]);
}

// GONE for a deleted line and for one an insert pushes past the last line.
export function mapIndex(edit: Edit, i: number): number {
    const { at, before } = edit;
    if (i < at[0]) return i;
    const spans = spansUpTo(edit, i);
    if (edit.insert) return i + before[spans] < edit.lines ? i + before[spans] : GONE;
    return i < at[spans - 1] + before[spans] - before[spans - 1] ? GONE : i - before[spans];
}

// Writes where the lines `start` to `end` are after the edit into `into`, or returns false when none is left. An end
// stops where a lone index would be gone: at the last line of the axis, or at the edge of the deleted lines.
export function mapSpan(edit: Edit, start: number, end: number, into: Span): boolean {
    const { at, before } = edit;
    if (end < at[0]) {
        into.start = start;
        into.end = end;
        return true;
    }
    const first = spansUpTo(edit, start);
    const last = spansUpTo(edit, end);
    if (edit.insert) {
        if (start + before[first] >= edit.lines) return false;
        into.start = start + before[first];
        into.end = Math.min(end + before[last], edit.lines - 1);
        return true;
    }
    // A line inside a deleted span stands for the line after the span as a start, and the line before it as an end.
    const startTaken = first > 0 && start < at[first - 1] + before[first] - before[first - 1];
    const endTaken = end < at[last - 1] + before[last] - before[last - 1];
    const from = startTaken ? at[first - 1] - before[first - 1] : start - before[first];
    const to = endTaken ? at[last - 1] - before[last - 1] - 1 : end - before[last];
    if (from > to) return false;
    into.start = from;
    into.end = to;
    return true;
}

// The first line at or after `i` that the edit keeps, which is past the last line when it keeps none.
export function keptFrom(edit: Edit, i: number): number {
    if (edit.insert) return i < firstPushed(edit) ? i : edit.lines;
    const { at, before } = edit;
    const spans = spansUpTo(edit, i);
    if (spans === 0) return i;
    return Math.max(i, at[spans - 1] + before[spans] - before[spans - 1]);
}

// The last line at or before `i` that the edit keeps, which is before the first line when it keeps none.
export function keptTo(edit: Edit, i: number): number {
    if (edit.insert) return Math.min(i, firstPushed(edit) - 1);
    const { at, before } = edit;
    const spans = spansUpTo(edit, i);
    if (spans === 0) return i;
    return i < at[spans - 1] + before[spans] - before[spans - 1] ? at[spans - 1] - 1 : i;
}

// The lines `start` to `end` where the edit leaves them, as spans that each hold lines side by side: a delete closes
// them up into one span, an insert parts them around the new lines. The lines it takes or pushes off are left out.
export function keptSpans(edit: Edit, start: number, end: number): [first: number, last: number][] {
    const first = keptFrom(edit, start);
    const last = keptTo(edit, end);
    if (first > last) return [];
    if (!edit.insert) return [[mapIndex(edit, first), mapIndex(edit, last)]];
    const { at, before } = edit;
    const parts: [number, number][] = [];
    let from = first;
    for (let span = spansUpTo(edit, first); from <= last; span += 1) {
        const to = span < at.length ? Math.min(last, at[span] - 1) : last;
        parts.push([from + before[span], to + before[span]]);
        from = to + 1;
    }
    return parts;
}
