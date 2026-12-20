// A find match's context is up to 24 characters each side of it, with an ellipsis where its line goes on.
import { expect, test } from 'bun:test';
import { matchContext } from '../../doc-search/match-context';

const long = `${'a'.repeat(30)} cat ${'b'.repeat(30)}`;

test.each([
    ['a short line whole', 'the cat sat', 4, 7, 'the cat sat'],
    ['a long line cut on both sides', long, 31, 34, `…${'a'.repeat(23)} cat ${'b'.repeat(23)}…`],
    ['a match at the start cut only after', `cat ${'b'.repeat(30)}`, 0, 3, `cat ${'b'.repeat(23)}…`],
    ['the spaces at its ends trimmed', '   cat   ', 3, 6, 'cat'],
])('%s', (_case, text, start, end, context) => {
    expect(matchContext(text, start, end)).toBe(context);
});
