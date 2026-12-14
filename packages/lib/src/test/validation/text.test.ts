// A name a suffix makes too long loses the end of its stem, never part of a character and never the suffix, and one
// that fits stays as it is. A text cut to a field's length keeps whole surrogate pairs, and a member's name is trimmed
// on both sides of its cut.
import { expect, test } from 'bun:test';
import { fitLength, fitMemberName, fitName, MAX_NAME_BYTES, MEMBER_NAME_MAX } from '../../validation/text';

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
    expect(fitLength('short', 10)).toBe('short');
    expect(fitLength('abcdef', 3)).toBe('abc');
    expect(fitLength('ab😀cd', 3)).toBe('ab');
    expect(fitLength('ab😀cd', 4)).toBe('ab😀');
});

test("a member's name is trimmed, cut to MEMBER_NAME_MAX and trimmed again", () => {
    expect(fitMemberName('  Ada  ')).toBe('Ada');
    expect(fitMemberName(`${'a'.repeat(MEMBER_NAME_MAX - 1)} b`)).toBe('a'.repeat(MEMBER_NAME_MAX - 1));
    expect(fitMemberName('x'.repeat(MEMBER_NAME_MAX + 5))).toBe('x'.repeat(MEMBER_NAME_MAX));
});
