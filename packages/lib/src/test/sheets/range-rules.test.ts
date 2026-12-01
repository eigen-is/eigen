import { describe, expect, test } from 'bun:test';
import type { Rect } from '../../sheets/ops';
import { coalescedRanges, nextRuleOrder, orderedRules, rangesAfter } from '../../sheets/range-rules';
import type { SingleRange } from '../../sheets/types';

const cell = (r: number, c: number): SingleRange => ({ row: [r, r], column: [c, c] });

describe('coalescedRanges', () => {
    test('one validated cell pasted down 10,000 rows is one range', () => {
        const ranges = Array.from({ length: 10_000 }, (_, r) => cell(r, 3));
        expect(coalescedRanges(ranges)).toEqual([{ row: [0, 9999], column: [3, 3] }]);
    });

    test('a block of cells is one range, and duplicates and covered ranges of one width go', () => {
        const block = [cell(1, 2), cell(0, 1), cell(1, 1), cell(0, 2)];
        expect(coalescedRanges(block)).toEqual([{ row: [0, 1], column: [1, 2] }]);
        const repeated = [cell(4, 0), cell(4, 0), { row: [2, 6], column: [0, 0] }, cell(4, 0)];
        expect(coalescedRanges(repeated)).toEqual([{ row: [2, 6], column: [0, 0] }]);
    });

    test('ranges that do not touch stay apart, in row order', () => {
        const apart = [cell(2, 0), cell(0, 2), cell(0, 0)];
        expect(coalescedRanges(apart)).toEqual([cell(0, 0), cell(0, 2), cell(2, 0)]);
    });
});

function cellsOf(rects: readonly Rect[]): Set<string> {
    const cells = new Set<string>();
    for (const [top, left, bottom, right] of rects) {
        for (let r = top; r <= bottom; r += 1) for (let c = left; c <= right; c += 1) cells.add(`${r},${c}`);
    }
    return cells;
}

describe('rangesAfter', () => {
    test('a rule keeps its cells outside what is cleared and takes in what lands, over 2,000 random cases', () => {
        let state = 7;
        const below = (n: number) => {
            state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
            return state % n;
        };
        const rect = (): Rect => {
            const [top, left] = [below(10), below(10)];
            return [top, left, top + below(3), left + below(3)];
        };
        const rects = (most: number) => Array.from({ length: below(most + 1) }, rect);
        for (let round = 0; round < 2000; round += 1) {
            const [ranges, cleared, landed] = [rects(4), rects(2), rects(3)];
            const after = rangesAfter(ranges, cleared, landed);
            const out = cellsOf(cleared);
            const expected = new Set([...cellsOf(ranges)].filter((cell) => !out.has(cell)));
            for (const cell of cellsOf(landed)) expected.add(cell);
            expect(cellsOf(after)).toEqual(expected);
            expect(after.length).toBeLessThanOrEqual(4 * ranges.length * (1 + cleared.length) + landed.length);
        }
        // One cell landed down the rest of its column joins it.
        expect(rangesAfter([[0, 0, 0, 0]], [], [[1, 0, 9, 0]])).toEqual([[0, 0, 9, 0]]);
    });
});

describe('orderedRules', () => {
    test('rules go by their order key, and rules two peers gave one key by id', () => {
        const rules = { b: { order: 'a1' }, z: { order: 'a0' }, a: { order: 'a1' }, c: { order: 'Zz' } };
        expect(orderedRules(rules).map(([id]) => id)).toEqual(['c', 'z', 'a', 'b']);
        expect(orderedRules(undefined)).toEqual([]);
    });

    test('a new rule takes a key after the last, on tied keys too', () => {
        expect(nextRuleOrder({})).toBe('a0');
        const next = nextRuleOrder({ a: { order: 'a1' }, b: { order: 'a1' }, c: { order: 'a0' } });
        expect(next > 'a1').toBe(true);
    });
});
