// A paint's lookup of what lies over a cell: inside its window one read of a grid laid out once, past it a walk of the
// items. Either way a later item over a cell has it.

import { describe, expect, test } from 'bun:test';
import { inViewLookup } from '../../../state/render/in-view';

describe('inViewLookup', () => {
    const lookup = inViewLookup(
        [0, 0, 4, 4],
        [
            { ranges: [[0, 0, 9, 9]], value: 'whole' },
            {
                ranges: [
                    [2, 2, 2, 2],
                    [7, 7, 7, 7],
                ],
                value: 'late',
            },
        ],
    );

    test('a cell of the window reads the last item over it, and one under none reads nothing', () => {
        expect(lookup(2, 2)).toBe('late');
        expect(lookup(1, 1)).toBe('whole');
        expect(lookup(4, 4)).toBe('whole');
        expect(inViewLookup([0, 0, 4, 4], [{ ranges: [[1, 1, 1, 1]], value: 'one' }])(0, 0)).toBeUndefined();
    });

    test('a cell past the window walks the items, the last first, the first included', () => {
        expect(lookup(7, 7)).toBe('late');
        expect(lookup(8, 8)).toBe('whole');
        expect(lookup(20, 20)).toBeUndefined();
    });
});
