import { expect, test } from 'bun:test';
import { extendSelectionGeometry } from '../../../state/modules/selection-geometry';

// Lines of 20 px, so line 3 runs from 60 to 80.
test.each([
    ['a line before the anchor', [60, 19, 3], [20, 40, 1], { start: 20, span: 59, selected: [1, 3] }],
    ['the anchor itself', [60, 19, 3], [60, 80, 3], { start: 60, span: 19, selected: [3, 3] }],
    ['a line after the anchor', [60, 19, 3], [80, 100, 4], { start: 60, span: 39, selected: [3, 4] }],
    ['the line after a hidden anchor', [60, 0, 3], [60, 80, 4], { start: 60, span: 19, selected: [3, 4] }],
    ["the first line of the anchor's merge", [40, 39, 3], [40, 60, 2], { start: 40, span: 39, selected: [2, 3] }],
] as const)('a range to %s runs in order', (_name, [anchorStart, anchorSpan, focus], [start, end, index], expected) => {
    expect(extendSelectionGeometry(anchorStart, anchorSpan, focus, start, end, index)).toMatchObject(expected);
});
