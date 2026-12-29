// The whole grid, where a move takes a rectangle, and the tests a sheet asks of its rectangles, such as whether two
// meet, whether one lies inside another and whether two of a list, or of two lists, share a cell. The workbook asks
// them of merges, rule ranges and the blocks an op names, and the op validators of a batch's runs and a sheet's merges,
// so both read one rule.

import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import type { MoveOp } from './ops';
import type { Rect } from './types';

// Up to this many rectangles in a list, or on one side of two, testing pair by pair is cheaper than a sweep.
const PAIRWISE_MOST = 32;

export const WHOLE_GRID: Rect = [0, 0, GRID_ROWS - 1, GRID_COLUMNS - 1];

// The smallest rectangle around one or more. A spread into Math.min would overflow the stack on a list of many.
export function boundsOf(rects: readonly Rect[]): Rect {
    let [top, left, bottom, right] = rects[0];
    for (const rect of rects) {
        top = Math.min(top, rect[0]);
        left = Math.min(left, rect[1]);
        bottom = Math.max(bottom, rect[2]);
        right = Math.max(right, rect[3]);
    }
    return [top, left, bottom, right];
}

export function meets(a: Rect, b: Rect): boolean {
    return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

export function within(inner: Rect, outer: Rect): boolean {
    return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

export function covers(rect: Rect, row: number, column: number): boolean {
    return row >= rect[0] && row <= rect[2] && column >= rect[1] && column <= rect[3];
}

export function sameRect(a: Rect, b: Rect): boolean {
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

// How far a move takes its block, in rows and in columns.
export function shiftOf({ from: [top, left], toRow, toColumn }: MoveOp): readonly [rows: number, columns: number] {
    return [toRow - top, toColumn - left];
}

// Where a rectangle of a move's block lands.
export function movedBy(op: MoveOp, [t, l, b, r]: Rect): Rect {
    const [rows, columns] = shiftOf(op);
    return [t + rows, l + columns, b + rows, r + columns];
}

// The cells two rectangles share, or null when they share none.
export function intersect(a: Rect, b: Rect): Rect | null {
    const both: Rect = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
    return both[0] <= both[2] && both[1] <= both[3] ? both : null;
}

// The cells of `target` that `block` does not hold, as at most four rectangles: the rows above and below the block,
// then beside it on its rows.
export function outsideOf(target: Rect, block: Rect): Rect[] {
    const [top, left, bottom, right] = target;
    if (top > block[2] || bottom < block[0] || left > block[3] || right < block[1]) return [target];
    const rects: Rect[] = [];
    if (top < block[0]) rects.push([top, left, block[0] - 1, right]);
    if (bottom > block[2]) rects.push([block[2] + 1, left, bottom, right]);
    const rows: [number, number] = [Math.max(top, block[0]), Math.min(bottom, block[2])];
    if (left < block[1]) rects.push([rows[0], left, rows[1], block[1] - 1]);
    if (right > block[3]) rects.push([rows[0], block[3] + 1, rows[1], right]);
    return rects;
}

// Whether no two rectangles share a cell.
export function disjoint(rects: readonly Rect[]): boolean {
    if (rects.length <= PAIRWISE_MOST) return !rects.some((a, i) => rects.some((b, j) => i < j && meets(a, b)));
    return sweep(rects, rects.length);
}

// Whether no rectangle of one list shares a cell with one of the other.
export function apart(a: readonly Rect[], b: readonly Rect[]): boolean {
    if (Math.min(a.length, b.length) <= PAIRWISE_MOST) return !a.some((x) => b.some((y) => meets(x, y)));
    return sweep([...a, ...b], a.length);
}

// A sweep across the columns counts, per side in Fenwick trees, the rectangles on the column that start and end at or
// above each row, so those meeting a newcomer are two prefix sums. Those before `split` meet the rest, or each other.
function sweep(rects: readonly Rect[], split: number): boolean {
    const n = rects.length;
    const count = n * 2;
    // Each top and bottom, packed above its slot so that a numeric sort orders them by row, takes its rank as its
    // place in the trees. On one row every top ranks below every bottom, so equal rows still compare as rows do.
    const rows = new Float64Array(count);
    for (let index = 0; index < n; index += 1) {
        rows[index] = rects[index][0] * count + index;
        rows[index + n] = rects[index][2] * count + index + n;
    }
    rows.sort();
    const places = new Int32Array(count);
    for (let rank = 0; rank < count; rank += 1) places[rows[rank] % count] = rank + 1;
    // An event is a rectangle entering at its left column or leaving after its right one, leaving first, its number
    // packed below its column so that a numeric sort orders them.
    const events = new Float64Array(count);
    for (let index = 0; index < n; index += 1) {
        events[index] = (rects[index][1] * 2 + 1) * count + index;
        events[index + n] = (rects[index][3] + 1) * 2 * count + index + n;
    }
    events.sort();
    const one = split === n;
    const starts = [new Int32Array(count + 1), new Int32Array(count + 1)];
    const ends = [new Int32Array(count + 1), new Int32Array(count + 1)];
    for (const key of events) {
        const event = key % count;
        const entering = event < n;
        const index = entering ? event : event - n;
        const side = index < split ? 0 : 1;
        const other = one ? 0 : 1 - side;
        if (entering && upTo(starts[other], places[index + n]) > upTo(ends[other], places[index] - 1)) return false;
        const delta = entering ? 1 : -1;
        for (let at = places[index]; at <= count; at += at & -at) starts[side][at] += delta;
        for (let at = places[index + n]; at <= count; at += at & -at) ends[side][at] += delta;
    }
    return true;
}

// The sum of a Fenwick tree's counts at places 1 to `place`.
function upTo(tree: Int32Array, place: number): number {
    let sum = 0;
    for (let at = place; at > 0; at -= at & -at) sum += tree[at];
    return sum;
}
