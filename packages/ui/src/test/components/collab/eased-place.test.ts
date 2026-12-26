// The movement a follower sees, as the owner chose it in a demo: it ends, never shoots past, feels the same on a screen
// with twice the frames, and what only the layout moved is there at once.

import { describe, expect, test } from 'bun:test';
import { EasedPlace } from '../../../components/collab/eased-place';

const SOFTNESS_MS = 90;

function moving(from: number, to: number): EasedPlace {
    const eased = new EasedPlace(SOFTNESS_MS);
    eased.rest({ y: from });
    eased.aim({ y: to });
    return eased;
}

function run(eased: EasedPlace, frameMs: number, ms: number): number[] {
    const path: number[] = [];
    for (let t = frameMs; t <= ms + 0.001; t += frameMs) {
        eased.step(frameMs);
        path.push(eased.at.y);
    }
    return path;
}

describe('EasedPlace', () => {
    test('gets there without shooting past, and then stands still', () => {
        const eased = moving(0, 1_000);
        const path = run(eased, 1000 / 60, 1_500);
        expect(path.every((y, i) => y >= (path[i - 1] ?? 0) && y <= 1_000)).toBe(true);
        expect(path.at(-1)).toBe(1_000);
        expect(eased.step(16)).toBe(false);
    });

    test('is at the same place on a screen with 60 and with 120 frames a second', () => {
        const slow = run(moving(0, 1_000), 1000 / 60, 600);
        const fast = run(moving(0, 1_000), 1000 / 120, 600);
        const apart = slow.map((y, i) => Math.abs(y - fast[i * 2 + 1]));
        expect(Math.max(...apart)).toBeLessThan(40);
    });

    test('keeps its speed when a new target comes in on the way', () => {
        const eased = moving(0, 1_000);
        const before = run(eased, 10, 100);
        eased.aim({ y: 1_100 });
        const after = run(eased, 10, 10);
        const [y1, y2] = before.slice(-2);
        expect(after[0] - y2).toBeGreaterThan((y2 - y1) * 0.8);
    });

    test('a layout that moves the target takes the movement along at once', () => {
        const still = moving(500, 500);
        still.shift({ y: 740 });
        expect(still.at).toEqual({ y: 740 });
        expect(still.step(16)).toBe(false);

        const eased = moving(0, 1_000);
        run(eased, 10, 100);
        const { y } = eased.at;
        eased.shift({ y: 1_240 });
        expect(eased.at.y).toBeCloseTo(y + 240, 6);
    });

    test('a long wait between two frames, as in a hidden tab, is a jump', () => {
        const eased = moving(0, 1_000);
        eased.step(5_000);
        expect(eased.at).toEqual({ y: 1_000 });
    });

    test('a number that is new starts at its target, and one that is gone is dropped', () => {
        const eased = moving(0, 1_000);
        run(eased, 10, 100);
        eased.aim({ y: 1_000, x: 30 });
        expect(eased.at.x).toBe(30);
        eased.aim({ x: 30 });
        eased.step(16);
        expect(eased.at).toEqual({ x: 30 });
    });
});
