// Where a row or column index goes when rows or columns are inserted or deleted, the one rule for everything that
// holds such an index, such as a formula's references and the ranges of merges and charts. One edit holds many spans
// of lines and maps an index through all of them at once, as the spans deleted one by one from the last or inserted
// one by one from the first would. The maps are blind to the axis, so the caller builds one edit for rows or columns.
// A span is never mapped as two single indices, because its ends clamp where a lone index would be gone.

// Spans of lines deleted, or inserted so that they are the new lines, ascending with no two touching.
export type Edit = {
    readonly insert: boolean;
    // The lines the axis holds.
    readonly lines: number;
    // Each span in the places before the edit: the first line a delete takes, or the line an insert pushes on.
    readonly at: readonly number[];
    // The lines of the spans before each one, and of all of them at its end.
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

// The line after the last one a delete's span takes.
export function spanEnd({ at, before }: Edit, span: number): number {
    return at[span] + before[span + 1] - before[span];
}

// The first line an insert pushes past the last line of the axis: from it on all are gone. It is never before the
// line the last span pushes on, as every span lies on the axis.
export function firstPushed({ lines, at, before }: Edit): number {
    return lines - before[at.length];
}

// spansUpTo for a caller whose lines ascend, as the ends of a reference do from host to host: `hint` is its answer
// for a line at or before `i`, and the next one lies at it or just past it, so a walk down a block costs a step per
// span, and a jump a search from there.
export function spansFrom(edit: Edit, i: number, hint: number): number {
    const { at } = edit;
    let low = hint;
    for (let step = 0; step < 4; step += 1) {
        if (low === at.length || at[low] > i) return low;
        low += 1;
    }
    let high = at.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (at[middle] <= i) low = middle + 1;
        else high = middle;
    }
    return low;
}

// GONE for a deleted line and for one an insert pushes past the last line.
export function mapIndex(edit: Edit, i: number): number {
    return i < edit.at[0] ? i : mapIndexAt(edit, i, spansUpTo(edit, i));
}

// mapIndex given the spans up to the line.
export function mapIndexAt(edit: Edit, i: number, spans: number): number {
    const { before } = edit;
    if (spans === 0) return i;
    if (edit.insert) return i + before[spans] < edit.lines ? i + before[spans] : GONE;
    return i < spanEnd(edit, spans - 1) ? GONE : i - before[spans];
}

// Writes where the lines `start` to `end` are after the edit into `into`, or returns false when none is left. An end
// stops where a lone index would be gone: at the last line of the axis, or at the edge of the deleted lines.
export function mapSpan(edit: Edit, start: number, end: number, into: Span): boolean {
    if (end < edit.at[0]) {
        into.start = start;
        into.end = end;
        return true;
    }
    return mapSpanAt(edit, start, end, spansUpTo(edit, start), spansUpTo(edit, end), into);
}

// mapSpan given the spans up to each end.
export function mapSpanAt(edit: Edit, start: number, end: number, first: number, last: number, into: Span): boolean {
    const { at, before } = edit;
    if (edit.insert) {
        if (start + before[first] >= edit.lines) return false;
        into.start = start + before[first];
        into.end = Math.min(end + before[last], edit.lines - 1);
        return true;
    }
    // A line inside a deleted span stands for the line after the span as a start, and the line before it as an end.
    const startTaken = first > 0 && start < spanEnd(edit, first - 1);
    const endTaken = end < spanEnd(edit, last - 1);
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
    const spans = spansUpTo(edit, i);
    return spans === 0 ? i : Math.max(i, spanEnd(edit, spans - 1));
}

// The last line at or before `i` that the edit keeps, which is before the first line when it keeps none.
export function keptTo(edit: Edit, i: number): number {
    if (edit.insert) return Math.min(i, firstPushed(edit) - 1);
    const spans = spansUpTo(edit, i);
    if (spans === 0) return i;
    return i < spanEnd(edit, spans - 1) ? edit.at[spans - 1] - 1 : i;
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
