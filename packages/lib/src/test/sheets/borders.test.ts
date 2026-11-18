import { describe, expect, test } from 'bun:test';
import {
    BORDER_LOOK_KEYS,
    BORDER_STYLES,
    borderInfoExtent,
    borderSidesToCss,
    cloneSides,
    forEachInRect,
    lookBorderSides,
    mergeEdgeSides,
    parseCellKey,
} from '../../sheets/borders';
import type { Rect } from '../../sheets/ops';

const SIDE = { style: 1, color: '#000' };
const RED = { style: 8, color: '#f00' };

// The canvas asks for the borders of the cells it paints on every frame, so a rect of its size is walked cell by
// cell, in one order, row by row, however the map is built. Only a larger rect walks a smaller map instead.
describe('forEachInRect', () => {
    const SIDES = { l: SIDE };
    const visited = (map: Record<string, typeof SIDES>, rect: [number, number, number, number]) => {
        const keys: string[] = [];
        forEachInRect(map, ...rect, (key) => keys.push(key));
        return keys;
    };

    test('a canvas-sized rect visits row by row, whatever order the map holds', () => {
        const map = { '3_0': SIDES, '0_2': SIDES, '1_1': SIDES, '9_9': SIDES };
        expect(visited(map, [0, 3, 0, 3])).toEqual(['0_2', '1_1', '3_0']);
    });

    test('a rect larger than the walk limit visits only the map entries inside it', () => {
        const map = { '5_1': SIDES, '2_0': SIDES, '2_500': SIDES };
        expect(visited(map, [0, 999_999, 0, 2]).sort()).toEqual(['2_0', '5_1']);
    });
});

describe('parseCellKey', () => {
    test('splits "r_c" into numbers', () => {
        expect(parseCellKey('12_3')).toEqual([12, 3]);
        expect(parseCellKey('0_0')).toEqual([0, 0]);
    });
});

describe('cloneSides', () => {
    test('copies each present side into a fresh object', () => {
        const sides = { l: SIDE, s: RED };
        const copy = cloneSides(sides);
        expect(copy).toEqual(sides);
        expect(copy.l).not.toBe(sides.l);
        expect('t' in copy).toBe(false);
    });
});

describe('mergeEdgeSides', () => {
    const mc: Rect = [1, 1, 2, 2];
    const all = { l: SIDE, r: SIDE, t: SIDE, b: SIDE, s: RED };

    test('keeps only the sides on the merge outer edge; the diagonal only on the master', () => {
        expect(mergeEdgeSides(all, mc, 1, 1)).toEqual({ l: SIDE, t: SIDE, s: RED });
        expect(mergeEdgeSides(all, mc, 2, 2)).toEqual({ r: SIDE, b: SIDE });
    });

    test('returns undefined when nothing survives', () => {
        expect(mergeEdgeSides({ l: SIDE, t: SIDE, s: RED }, mc, 2, 2)).toBeUndefined();
    });
});

describe('BORDER_STYLES canvas paint', () => {
    // Pins the exact dash/lineWidth the old re-capitalize cascade produced, per ordinal 1-13, so
    // the canvas stays pixel-identical. Double (7) and slantDashDot (12) paint at lineWidth 1 by
    // design (screen-vs-print divergence), even though their css is 3px/2px.
    test('dash + lineWidth per ordinal', () => {
        const paint = Object.fromEntries(
            Object.entries(BORDER_STYLES).map(([ord, s]) => [ord, { dash: s.dash, lineWidth: s.lineWidth }]),
        );
        expect(paint).toEqual({
            1: { dash: [0], lineWidth: 1 },
            2: { dash: [1, 2], lineWidth: 1 },
            3: { dash: [2], lineWidth: 1 },
            4: { dash: [3], lineWidth: 1 },
            5: { dash: [2, 5, 2], lineWidth: 1 },
            6: { dash: [2, 2, 5, 2, 2], lineWidth: 1 },
            7: { dash: [0], lineWidth: 1 },
            8: { dash: [0], lineWidth: 2 },
            9: { dash: [3], lineWidth: 2 },
            10: { dash: [2, 5, 2], lineWidth: 2 },
            11: { dash: [2, 2, 5, 2, 2], lineWidth: 2 },
            12: { dash: [2, 5, 2], lineWidth: 1 },
            13: { dash: [0], lineWidth: 3 },
        });
    });
});

describe('borderSidesToCss', () => {
    test('emits a declaration per present side, skipping the diagonal, no trailing ;', () => {
        expect(borderSidesToCss({ l: { style: 1, color: '#000' }, b: { style: 8, color: '#f00' }, s: SIDE })).toEqual([
            'border-left:1px solid #000',
            'border-bottom:2px solid #f00',
        ]);
    });

    test('mapColor rewrites each color (the BE export passes its escaper)', () => {
        expect(borderSidesToCss({ t: { style: 1, color: 'x' } }, (c) => `[${c}]`)).toEqual([
            'border-top:1px solid [x]',
        ]);
    });
});

describe('borderInfoExtent', () => {
    test('bounds the raw keys', () => {
        expect(borderInfoExtent({ '2_3': { l: SIDE }, '5_1': { b: SIDE } })).toEqual({
            minRow: 2,
            minCol: 1,
            maxRow: 5,
            maxCol: 3,
        });
    });

    // A lookup builds the key from the cell, so a key that isn't the cell's own spelling borders nothing.
    test('a key no lookup finds sizes nothing', () => {
        const borderInfo = { '1e3_0': { l: SIDE }, '-1_0': { l: SIDE }, '2_03': { l: SIDE }, '1.5_1': { l: SIDE } };
        expect(borderInfoExtent({ ...borderInfo, NaN_0: { l: SIDE }, '2_3': { b: SIDE } })).toEqual({
            minRow: 2,
            minCol: 3,
            maxRow: 2,
            maxCol: 3,
        });
    });

    test('empty map is an inverted box that merges as a no-op', () => {
        expect(borderInfoExtent({})).toEqual({
            minRow: Number.MAX_SAFE_INTEGER,
            minCol: Number.MAX_SAFE_INTEGER,
            maxRow: -1,
            maxCol: -1,
        });
    });
});

describe('a look and its border sides', () => {
    test('lookBorderSides reads each side from its key, and undefined for a look without one', () => {
        expect(lookBorderSides({ bdt: SIDE, bdb: RED, bdl: SIDE, bdr: RED, bdd: SIDE, bl: 1 })).toEqual({
            t: SIDE,
            b: RED,
            l: SIDE,
            r: RED,
            s: SIDE,
        });
        expect(lookBorderSides({ bdr: RED })).toEqual({ r: RED });
        expect(lookBorderSides({ bl: 1, fa: '0.00' })).toBeUndefined();
    });

    test('BORDER_LOOK_KEYS names every side once, top, bottom, left, right, then the diagonal', () => {
        expect(BORDER_LOOK_KEYS).toEqual([
            ['t', 'bdt'],
            ['b', 'bdb'],
            ['l', 'bdl'],
            ['r', 'bdr'],
            ['s', 'bdd'],
        ]);
    });
});
