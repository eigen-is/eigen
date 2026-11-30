// The one adder: the sum of what a walk hands out, as adding number by number in written order gives it. A stretch
// of equal elements of an array, such as the million blank rows under a column's cells, is one multiplication while
// every sum on the way is a whole number a double holds exactly, and else a loop of single additions, each spent
// as work.

import type { Recalc } from '../recalc/recalc';
import type { Walk } from './walk';

// `start` and everything the walk still hands out, added on to it, with the sum before the last addition left in
// `walk.before`: `before` when the walk hands out nothing.
export function add(walk: Walk, recalc: Recalc, start: number, before: number): number {
    let sum = start;
    let last = before;
    while (walk.next()) {
        if (walk.reps !== null || walk.rows !== 1) {
            sum = addRow(walk, recalc, sum);
            last = walk.before;
            continue;
        }
        const { num, to } = walk;
        for (let i = walk.from; i < to - 1; i += 1) sum += num[i];
        last = sum;
        sum += num[to - 1];
    }
    walk.before = last;
    return sum;
}

// `start` and a stored row of an array that stands for more than its own numbers, with the sum before the last
// addition left in `walk.before`. It is apart from the loop above, which must stay small to stay fast.
function addRow(walk: Walk, recalc: Recalc, start: number): number {
    const { num, from, to, reps, rows } = walk;
    let sum = start;
    let cells = 0;
    let equal = true;
    for (let i = from; i < to; i += 1) {
        cells += reps === null ? 1 : reps[i];
        equal &&= num[i] === num[from];
    }
    if (equal) {
        walk.before = repeated(recalc, sum, num[from], cells * rows - 1);
        return walk.before + num[from];
    }
    // A row of different numbers that stands for many written rows is added that many times over.
    recalc.spend((rows - 1) * (to - from));
    for (let row = 0; row < rows; row += 1) {
        for (let i = from; i < to; i += 1) {
            walk.before = reps === null ? sum : repeated(recalc, sum, num[i], reps[i] - 1);
            sum = walk.before + num[i];
        }
    }
    return sum;
}

// `start` after `value` was added to it `times` times, one addition at a time.
function repeated(recalc: Recalc, start: number, value: number, times: number): number {
    if (times === 0) return start;
    const once = start + value;
    // A sum the value does not move stays, as 0 added to -0 is 0 and then the same.
    if (once === start) return once;
    const whole = Number.isInteger(start) && Number.isInteger(value);
    if (whole && Math.abs(start) + times * Math.abs(value) <= 2 ** 53) return start + times * value;
    recalc.spend(times);
    let sum = once;
    for (let i = 1; i < times; i += 1) sum += value;
    return sum;
}
