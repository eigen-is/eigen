// A number a route would refuse says what fits, an emptied field's NaN included, and one that fits says nothing.
import { expect, test } from 'bun:test';
import { QUOTA_MIN_MB } from '../../constants/settings';
import { quotaProblem, wholeNumberProblem } from '../../validation';

test.each<[number, string | false]>([
    [1, false],
    [3650, false],
    [0, 'Use a whole number from 1 to 3,650'],
    [3651, 'Use a whole number from 1 to 3,650'],
    [7.5, 'Use a whole number from 1 to 3,650'],
    [Number.NaN, 'Use a whole number from 1 to 3,650'],
])('a whole number from 1 to 3,650: %p', (value, problem) => {
    expect(wholeNumberProblem(value, 1, 3650)).toBe(problem);
});

test('a whole number with no maximum', () => {
    expect(wholeNumberProblem(0, 0)).toBe(false);
    expect(wholeNumberProblem(100_000, 0)).toBe(false);
    expect(wholeNumberProblem(-1, 0)).toBe('Use a whole number, 0 or more');
});

test('a quota has a minimum and may be a fraction', () => {
    expect(quotaProblem(QUOTA_MIN_MB)).toBe(false);
    expect(quotaProblem(QUOTA_MIN_MB + 0.5)).toBe(false);
    expect(quotaProblem(QUOTA_MIN_MB - 1)).toBe(`Use at least ${QUOTA_MIN_MB} MB`);
    expect(quotaProblem(Number.NaN)).toBe(`Use at least ${QUOTA_MIN_MB} MB`);
});
