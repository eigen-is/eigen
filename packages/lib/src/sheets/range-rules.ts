// A sheet's range rules, its conditional formats and its data-validation rules: each kind a record of rules by id,
// every rule over its ranges with a fractional order key. The caps on a rule's ranges and a sheet's rules, the order
// every reader walks rules in, the key a new rule takes and the range helpers live here, shared by the book, the
// importer and the xlsx export.

import { generateKeyBetween } from '../vector/fractional-index';
import { outsideOf } from './rect';
import type { Rect } from './types';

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
export function coalescedRanges(ranges: readonly Rect[]): Rect[] {
    return mergedAlong(mergedAlong(ranges, 0), 1);
}

// A rule's ranges with the cells of `cleared` taken out and `landed` added, joined into as few as they make, as a cut
// or a landing leaves them.
export function rangesAfter(ranges: readonly Rect[], cleared: readonly Rect[], landed: readonly Rect[]): Rect[] {
    let kept = [...ranges];
    for (const area of cleared) kept = kept.flatMap((range) => outsideOf(range, area));
    return coalescedRanges([...kept, ...landed]);
}

// Ranges sorted by their span across the axis, 0 the rows and 1 the columns, then joined along it where one span repeats
// and the runs touch.
function mergedAlong(ranges: readonly Rect[], axis: 0 | 1): Rect[] {
    const across = 1 - axis;
    const sorted = [...ranges].sort(
        (a, b) => a[across] - b[across] || a[across + 2] - b[across + 2] || a[axis] - b[axis],
    );
    const merged: Rect[] = [];
    for (const range of sorted) {
        const last = merged.at(-1);
        const sameSpan = last && last[across] === range[across] && last[across + 2] === range[across + 2];
        if (!sameSpan || range[axis] > last[axis + 2] + 1) {
            merged.push(range);
            continue;
        }
        const [top, left, bottom, right] = last;
        merged[merged.length - 1] = [top, left, Math.max(bottom, range[2]), Math.max(right, range[3])];
    }
    return merged;
}
