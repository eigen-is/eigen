import { expect, test } from 'bun:test';
import { spellListNumber } from '../../lib/document/list-number';

test.each<[string | undefined, number, string]>([
    ['1', 12, '12'],
    [undefined, 12, '12'],
    ['a', 1, 'a'],
    ['a', 27, 'aa'],
    ['A', 28, 'BB'],
    ['a', 0, 'a'],
    ['i', 1994, 'mcmxciv'],
    ['I', 4, 'IV'],
    // Rome had no 0 and wrote no 4000.
    ['I', 0, '0'],
    ['i', 4000, '4000'],
])('type %p draws %d as %s', (type, value, drawn) => {
    expect(spellListNumber(value, type)).toBe(drawn);
});
