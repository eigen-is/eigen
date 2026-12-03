// A sheet's range rules, its conditional formats and its data-validation rules: each kind a record of rules by id,
// every rule over its ranges with a fractional order key. The caps on a rule's ranges and a sheet's rules, the order
// every reader walks rules in, the key a new rule takes and the range helpers live here, shared by the book, the
// importer and the xlsx export.

import { generateKeyBetween } from '../vector/fractional-index';
import type { Rect } from './ops';
import { outsideOf } from './rect';
import type { SingleRange } from './types';

// The most ranges one rule holds, which bounds what one write of a rule costs every tab. Excel's selection holds at
// most 2,048 ranges, and the editor's cuts split a range into up to four.
export const MAX_RULE_RANGES = 4 * 2048;

// The most rules of one kind a sheet holds. With the range cap it bounds what a reader that walks every rule pays,
// such as the painter and the export.
export const MAX_VALIDATIONS = 1024;
export const MAX_CONDITIONAL_FORMATS = 1024;

// A sheet's rules with their ids, first to last, and the last rule over a cell wins it. Rules two peers added at once
// share a key, and every reader then orders them by id.
export function orderedRules<R extends { order: string }>(
    rules: Readonly<Record<string, R>> | undefined,
): [string, R][] {
    return Object.entries(rules ?? {}).sort(([idA, a], [idB, b]) => compareRules(a.order, idA, b.order, idB));
}

export function compareRules(orderA: string, idA: string, orderB: string, idB: string): number {
    if (orderA !== orderB) return orderA < orderB ? -1 : 1;
    return idA < idB ? -1 : idA > idB ? 1 : 0;
}

// The order key of a rule added after every rule the sheet holds, so the newest rule is the last.
export function nextRuleOrder(rules: Readonly<Record<string, { order: string }>> | undefined): string {
    let last: string | null = null;
    for (const { order } of Object.values(rules ?? {})) if (last === null || order > last) last = order;
    return generateKeyBetween(last, null);
}

// The same cells in fewer ranges. Two ranges of one width join where they touch or overlap, first down the rows,
// then across the columns, so a duplicate goes and one cell pasted down a column becomes one range.
export function coalescedRanges(ranges: readonly SingleRange[]): SingleRange[] {
    return mergedAlong(mergedAlong(ranges, 'row'), 'column');
}

// A rule's ranges with the cells of `cleared` taken out and `landed` added, joined into as few as they make, as a cut
// or a landing leaves them.
export function rangesAfter(ranges: readonly Rect[], cleared: readonly Rect[], landed: readonly Rect[]): Rect[] {
    let kept = [...ranges];
    for (const area of cleared) kept = kept.flatMap((range) => outsideOf(range, area));
    const joined = coalescedRanges(
        [...kept, ...landed].map(([top, left, bottom, right]) => ({ row: [top, bottom], column: [left, right] })),
    );
    return joined.map(({ row, column }): Rect => [row[0], column[0], row[1], column[1]]);
}

export function rangesOverlap(a: SingleRange, b: SingleRange): boolean {
    return a.row[0] <= b.row[1] && b.row[0] <= a.row[1] && a.column[0] <= b.column[1] && b.column[0] <= a.column[1];
}

// Ranges sorted by their span across the axis, then joined along it where one span repeats and the runs touch.
function mergedAlong(ranges: readonly SingleRange[], axis: 'row' | 'column'): SingleRange[] {
    const across = axis === 'row' ? 'column' : 'row';
    const sorted = [...ranges].sort(
        (a, b) => a[across][0] - b[across][0] || a[across][1] - b[across][1] || a[axis][0] - b[axis][0],
    );
    const merged: SingleRange[] = [];
    for (const range of sorted) {
        const last = merged.at(-1);
        const sameSpan = last && last[across][0] === range[across][0] && last[across][1] === range[across][1];
        if (!sameSpan || range[axis][0] > last[axis][1] + 1) {
            merged.push(range);
            continue;
        }
        if (range[axis][1] <= last[axis][1]) continue;
        const run = [last[axis][0], range[axis][1]];
        merged[merged.length - 1] = axis === 'row' ? { row: run, column: last.column } : { row: last.row, column: run };
    }
    return merged;
}
