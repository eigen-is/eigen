// A name a suffix makes too long loses the end of its stem, never part of a character and never the suffix, and one
// that fits stays as it is. A text cut to a field's length keeps whole surrogate pairs.
import { expect, test } from 'bun:test';
import { fitName, MAX_NAME_BYTES, truncateText, truncateToBytes } from '../../validation/text';

const bytes = (text: string) => new TextEncoder().encode(text).length;

test('a name that fits keeps its stem whole, up to the last byte', () => {
    expect(fitName('photo', ' (2).jpg')).toBe('photo (2).jpg');
    const longest = 'a'.repeat(MAX_NAME_BYTES - 4);
    expect(fitName(longest, '.jpg')).toBe(`${longest}.jpg`);
});

test.each(['a', 'é', '名', '😀'])('a stem of %p too long is cut on a whole character', (char) => {
    const name = fitName(char.repeat(300), ' (2).jpg');
    expect(name).toEndWith(`${char} (2).jpg`);
    expect(bytes(name)).toBeLessThanOrEqual(MAX_NAME_BYTES);
    expect(bytes(name) + bytes(char)).toBeGreaterThan(MAX_NAME_BYTES);
});

test("a text cut to a field's length keeps what fits and drops a surrogate pair the cut would split", () => {
    expect(truncateText('short', 10)).toBe('short');
    expect(truncateText('abcdef', 3)).toBe('abc');
    expect(truncateText('ab😀cd', 3)).toBe('ab');
    expect(truncateText('ab😀cd', 4)).toBe('ab😀');
});

test.each(['a', 'é', '名', '😀'])('a text of %p cut to bytes keeps as many whole characters as fit', (char) => {
    for (const max of [0, 1, 2, 3, 4, 5, 10]) {
        const cut = truncateToBytes(char.repeat(10), max);
        expect(cut).toBe(char.repeat(Math.min(10, Math.floor(max / bytes(char)))));
    }
});
