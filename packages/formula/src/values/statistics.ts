// The arithmetic the statistical functions share: how far numbers lie from their mean, the number at a place
// between two of a sorted list, and the rank of a number among others. Each takes plain lists of numbers that a
// function already collected, and answers a number. What a function makes of no number at all is its own.

import { compare15 } from './precision';

export function mean(values: ArrayLike<number>): number {
    let sum = 0;
    for (let i = 0; i < values.length; i += 1) sum += values[i];
    return sum / values.length;
}

export function squaredDeviations(values: ArrayLike<number>): number {
    return coDeviations(values, values);
}

// Both lists have one length.
export function coDeviations(xs: ArrayLike<number>, ys: ArrayLike<number>): number {
    const meanX = mean(xs);
    const meanY = mean(ys);
    let sum = 0;
    for (let i = 0; i < xs.length; i += 1) sum += (xs[i] - meanX) * (ys[i] - meanY);
    return sum;
}

// The number at a position from 0 that may lie between two places of a list that is sorted upward.
export function interpolated(sorted: ArrayLike<number>, position: number): number {
    const below = Math.floor(position);
    const part = position - below;
    return part === 0 ? sorted[below] : sorted[below] + part * (sorted[below + 1] - sorted[below]);
}

// The rank from 1 of a number among the others, or 0 when the list does not hold it. Numbers equal in the 15
// digits Excel compares take the first of their ranks, or share the mean of them.
export function rankAmong(values: ArrayLike<number>, value: number, ascending: boolean, shared: boolean): number {
    let ahead = 0;
    let ties = 0;
    for (let i = 0; i < values.length; i += 1) {
        const order = compare15(values[i], value);
        if (order === 0) ties += 1;
        else if (order < 0 === ascending) ahead += 1;
    }
    if (ties === 0) return 0;
    return shared ? ahead + (ties + 1) / 2 : ahead + 1;
}
