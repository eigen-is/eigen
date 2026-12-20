// A text editor's match id is its `from:to`, and one that is malformed or out of the document's range parses to null.
import { expect, test } from 'bun:test';
import { matchId, parseMatchId } from '../../doc-search/match-id';

test('an id parses back to the range it was built from', () => {
    expect(parseMatchId(matchId(3, 7), 10)).toEqual({ from: 3, to: 7 });
});

test.each([
    ['a range ending at the size', '0:10', 10, { from: 0, to: 10 }],
    ['a range past the size', '4:11', 10, null],
    ['an empty range', '4:4', 10, null],
    ['a reversed range', '7:3', 10, null],
    ['a negative start', '-1:3', 10, null],
    ['a fraction', '1.5:3', 10, null],
    ['a non-number', 'a:3', 10, null],
    ['an id with one number', '3', 10, null],
])('%s', (_case, id, size, range) => {
    expect(parseMatchId(id, size)).toEqual(range);
});
