import { describe, expect, test } from 'bun:test';
import type { Reference } from '../../types/owner';
import { parseReference } from '../../types/owner';
import { cutOnTokenEdge, findMentions, formatMention, mentionsAsText, readMention } from '../../validation';

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}

const ANNA = ref('Anna0123456789abcdefABCDEFghijkl');
const JAN = ref('jan@other.org');
const names: Record<string, string> = { [ANNA]: 'Anna Jansen', [JAN]: 'Jan Smit' };
const nameOf = (person: Reference) => names[person] ?? 'nobody';

describe('a mention token', () => {
    test('is <@ and the reference and >, for a member and for a guest', () => {
        expect(formatMention(ANNA)).toBe(`<@${ANNA}>`);
        expect(formatMention(JAN)).toBe('<@jan@other.org>');
        const text = `hi ${formatMention(ANNA)} and ${formatMention(JAN)}`;
        expect(findMentions(text)).toEqual([
            { start: 3, end: 3 + ANNA.length + 3, ref: ANNA },
            { start: text.indexOf('<@jan'), end: text.length, ref: JAN },
        ]);
    });

    test('an address in the text is no mention', () => {
        expect(findMentions('ask anna@acme.com or @jan@other.org')).toEqual([]);
    });

    test('a token whose inside is no reference stays text, such as a bad address or a space', () => {
        for (const text of ['<@Jan@Other.org>', '<@jan @other.org>', '<@>', '<@not-a-reference>']) {
            expect({ text, found: findMentions(text) }).toEqual({ text, found: [] });
        }
    });

    test('an address holding < or > is never read as a token, nor an address inside one', () => {
        expect(findMentions('<@a<b@other.org>')).toEqual([]);
        expect(findMentions('<@<@jan@other.org>>')).toEqual([{ start: 2, end: 18, ref: JAN }]);
    });

    test('a token inside text that looks like a tag or a link is still one token', () => {
        expect(findMentions(`<b>${formatMention(JAN)}</b>`).map((m) => m.ref)).toEqual([JAN]);
        expect(findMentions(`https://example.com/${formatMention(ANNA)}`).map((m) => m.ref)).toEqual([ANNA]);
    });

    test('readMention reads a text that is one token and nothing else', () => {
        expect(readMention(formatMention(ANNA))).toBe(ANNA);
        expect(readMention(`${formatMention(ANNA)} everyone`)).toBeNull();
        expect(readMention('anna@acme.com')).toBeNull();
    });
});

describe('a token as plain text', () => {
    test('is @ and the name it is given', () => {
        expect(mentionsAsText(`thanks ${formatMention(ANNA)}, and ${formatMention(JAN)}!`, nameOf)).toBe(
            'thanks @Anna Jansen, and @Jan Smit!',
        );
    });

    test('leaves an address as it is', () => {
        expect(mentionsAsText('mail anna@acme.com', nameOf)).toBe('mail anna@acme.com');
    });
});

describe('cutOnTokenEdge', () => {
    const plain = (length: number) => 'x'.repeat(length);

    test('cuts plain text at the limit and marks the cut', () => {
        expect(cutOnTokenEdge(plain(120), 100)).toBe(`${plain(100)}…`);
        expect(cutOnTokenEdge(plain(100), 100)).toBe(plain(100));
        expect(cutOnTokenEdge('short', 100)).toBe('short');
    });

    test('never cuts through a token at character 98 of a notification body', () => {
        const text = `${plain(98)}${formatMention(ANNA)} more`;
        expect(cutOnTokenEdge(text, 100)).toBe(`${plain(98)}…`);
    });

    test('never cuts through a token at character 78 of a history preview', () => {
        const text = `${plain(78)}${formatMention(JAN)}`;
        expect(cutOnTokenEdge(text, 80)).toBe(`${plain(78)}…`);
    });

    test('counts a token as ten characters, so three mentions leave room for the text', () => {
        const text = `${formatMention(ANNA)} ${formatMention(ANNA)} ${formatMention(ANNA)} ${plain(80)}`;
        const cut = cutOnTokenEdge(text, 100);
        expect(findMentions(cut)).toHaveLength(3);
        expect(cut).toBe(`${formatMention(ANNA)} ${formatMention(ANNA)} ${formatMention(ANNA)} ${plain(67)}…`);
    });

    test('keeps a token that ends on the limit whole', () => {
        const text = `${plain(90)}${formatMention(JAN)}`;
        expect(cutOnTokenEdge(text, 100)).toBe(text);
    });
});
