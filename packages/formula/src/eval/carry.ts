// What a call found in the rows of a range from its top down, so a call whose range reaches further, as each
// formula of a running total does, computes, checks and walks only the rows below, and an ask of the same range
// at the next cell reads none. A carry is true until a write, an edit, a flagging or a loop that closes, each of
// which moves the recalc's era, and a carry of another era is started over: the passes of one settle, however
// small, go on from the same carries. An ask has an era and slots of its own, which a pass moves too.

import type { FormulaError } from '../values/errors';
import type { Reference } from '../values/value';
import type { Family } from './families';

// What a walk of the numbers answers: a count, a sum, the least and the most.
export const Answer = { Count: 0, Sum: 1, Least: 2, Most: 3 } as const;
export type Answer = (typeof Answer)[keyof typeof Answer];

// Each answer over no numbers, which the walk of the first rows starts from.
export const NOTHING: readonly number[] = [0, 0, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

const SLOTS = 16;

export class Carry {
    // The range but for its bottom, what of the family a walk of a range reads, the skips, and the era.
    public sheet = -1;
    public top = 0;
    public left = 0;
    public right = 0;
    public walks = 0;
    public skips = 0;
    public era = -1;
    // The row the computed and checked rows end above, and the first error among them.
    public settled = 0;
    public error: FormulaError | null = null;
    // Per answer the row it ends above, its value there and the cells counted; of the sum, the sum before its last
    // addition, which the snap next to zero reads.
    public readonly ends = new Float64Array(4);
    public readonly values = new Float64Array(4);
    public readonly counts = new Float64Array(4);
    public before = 0;

    // Whether the carry is of `area`'s range, its bottom aside, walked by `family` past `skips` in `era`: a call
    // that took it asks again once formulas computed meanwhile could have taken it for another range.
    public isOf(area: Reference, family: Family, skips: number, era: number): boolean {
        const walks = family.kinds | (family.errors << 8);
        const same = this.top === area.top && this.left === area.left && this.right === area.right;
        return same && this.sheet === area.sheet && this.walks === walks && this.skips === skips && this.era === era;
    }
}

export class Carries {
    // The carries of a pass, then those of an ask, whose era is below 0: neither takes a slot from the other.
    private readonly slots = Array.from({ length: 2 * SLOTS }, () => new Carry());

    // The carry of `area` walked by `family`, which reads only the kinds it counts, past `skips` in `era`: one that
    // knows rows down to its last at most, or one started over that knows none.
    public of(area: Reference, family: Family, skips: number, era: number): Carry {
        const { sheet, top, left, right } = area;
        const { kinds, errors } = family;
        // Ranges side by side, ranges 16 columns apart and calls that skip other rows fall in slots of their own.
        const columns = left * 17 + (left >> 4) * 9 + (right - left) * 13;
        const slot = (sheet * 7 + top * 31 + columns + kinds * 3 + errors * 5 + skips * 11) & (SLOTS - 1);
        const carry = this.slots[era < 0 ? slot + SLOTS : slot];
        if (carry.isOf(area, family, skips, era) && carry.settled <= area.bottom + 1) return carry;
        carry.sheet = sheet;
        carry.top = top;
        carry.left = left;
        carry.right = right;
        carry.walks = kinds | (errors << 8);
        carry.skips = skips;
        carry.era = era;
        carry.settled = top;
        carry.error = null;
        carry.ends.fill(top);
        return carry;
    }
}
