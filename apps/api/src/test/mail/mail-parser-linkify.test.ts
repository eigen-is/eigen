import { describe, expect, test } from 'bun:test';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { textToHtml } from '../../lib/mail/mail-parser/html';
import { findLinks } from '../../lib/mail/mail-parser/linkify';

function hrefs(text: string): string[] {
    return findLinks(text).map((link) => link.href);
}

function linked(text: string): string[] {
    return findLinks(text).map((link) => text.slice(link.start, link.end));
}

describe('findLinks', () => {
    test('http(s) and mailto: URLs link as written', () => {
        expect(hrefs('See http://example.com and https://example.com/path?q=1 or mailto:sales@example.com')).toEqual([
            'http://example.com',
            'https://example.com/path?q=1',
            'mailto:sales@example.com',
        ]);
    });

    test('a link at the very start and the very end of the text', () => {
        expect(linked('https://example.com/start then https://example.com/end')).toEqual([
            'https://example.com/start',
            'https://example.com/end',
        ]);
    });

    test('bare e-mail addresses become mailto: links', () => {
        expect(hrefs('Mail first.last+tag@sub.example.com today')).toEqual(['mailto:first.last+tag@sub.example.com']);
    });

    test.each([
        "sean.o'brien@example.com",
        'r&d@example.com',
        'müller@example.com',
        'josé@example.com',
        'иван@пример.рф',
        'info@example.xn--p1ai',
    ])('%s links whole, bare and after mailto:', (address) => {
        expect(hrefs(`Mail '${address}', or *${address}*.`)).toEqual([`mailto:${address}`, `mailto:${address}`]);
        expect(hrefs(`<mailto:${address}?subject=Hi>`)).toEqual([`mailto:${address}?subject=Hi`]);
    });

    test.each([
        'a=bob@example.com',
        'bounce+bob=example.com@example.org',
        'o’brien@example.com',
        '張@example.com',
        'bob@example.com_old',
        'old_bob@example.com_',
        '_@example.com_',
        'bob.@example.com',
        '"bob smith"@example.com',
        'bob@mail.example.com-old',
        'bob@example.みんな',
        `${'a'.repeat(250)}@example.com`,
    ])('%s makes no link, since only a part of it could', (address) => {
        expect(findLinks(`Mail ${address} today`)).toEqual([]);
    });

    test.each([
        ['Name|bob@example.com|Phone', ['bob@example.com']],
        ['tel.123/bob@example.com', ['bob@example.com']],
        ['info@example.com/sales@example.com', ['info@example.com', 'sales@example.com']],
        ['_bob@example.com_', ['bob@example.com']],
        ['__bob_smith@example.com__.', ['bob_smith@example.com']],
        ['_bob@example.com', ['_bob@example.com']],
    ])('the address in %s links without what is around it', (text, addresses) => {
        expect(hrefs(text)).toEqual(addresses.map((address) => `mailto:${address}`));
    });

    test('an address between words of a script without spaces still links', () => {
        expect(linked('メールはinfo@example.comまで')).toEqual(['info@example.com']);
    });

    test('www. hosts get an http:// href; bare domains are not guessed', () => {
        expect(findLinks('Docs: www.example.com/docs#top, not example.com or mail.example.com')).toEqual([
            { start: 6, end: 30, href: 'http://www.example.com/docs#top' },
        ]);
    });

    test('Bluesky handles link to the profile; an e-mail address is never also a handle', () => {
        expect(findLinks('Follow @reinder.bsky.social. Mail hello@example.com, not @@nope or foo@@bar')).toEqual([
            { start: 7, end: 27, href: 'https://bsky.app/profile/reinder.bsky.social' },
            { start: 34, end: 51, href: 'mailto:hello@example.com' },
        ]);
        expect(linked('.@ann or "@bob"')).toEqual(['@ann', '@bob']);
    });

    test('a URL does not start in the middle of a word', () => {
        expect(hrefs('xhttps://example.com foo.www.example.com')).toEqual([]);
    });

    test.each(['mailto:.', 'https://)', 'http://...', 'mailto:bob@.'])('%s has no address to link', (text) => {
        expect(findLinks(`(${text} `)).toEqual([]);
    });

    test('trailing sentence punctuation stays outside the link', () => {
        expect(
            linked(
                'Go to https://example.com/a. Or https://example.com/b, https://example.com/c; ok? https://example.com/d!',
            ),
        ).toEqual(['https://example.com/a', 'https://example.com/b', 'https://example.com/c', 'https://example.com/d']);
    });

    test('closing brackets are trimmed only when unbalanced', () => {
        expect(
            linked(
                '(see https://example.com/a) and https://en.wikipedia.org/wiki/Foo_(bar)) and [https://example.com/b]',
            ),
        ).toEqual(['https://example.com/a', 'https://en.wikipedia.org/wiki/Foo_(bar)', 'https://example.com/b']);
    });

    test.each([
        ['[https://example.com/a](https://example.com/b)', ['https://example.com/a', 'https://example.com/b']],
        ['(https://example.com/a),(https://example.com/b)', ['https://example.com/a', 'https://example.com/b']],
        ['https://example.com/a)(b', ['https://example.com/a']],
        ['https://example.com/(a.b).)', ['https://example.com/(a.b)']],
        ['https://example.com/[a](b)', ['https://example.com/[a](b)']],
        ['{www.example.com/a}?', ['www.example.com/a']],
    ])('the link in %s ends at a bracket it did not open', (text, links) => {
        expect(linked(text)).toEqual(links);
    });

    test('quotes and angle brackets delimit a URL', () => {
        expect(linked('<https://example.com/a> "https://example.com/b" \'https://example.com/c\'')).toEqual([
            'https://example.com/a',
            'https://example.com/b',
            'https://example.com/c',
        ]);
    });

    test('non-ASCII path characters are part of the URL', () => {
        expect(linked('https://example.com/über?q=ü')).toEqual(['https://example.com/über?q=ü']);
    });

    test('a body full of addresses links in linear time', () => {
        const text = 'a@example.com b@example.com '.repeat(1500);
        const started = performance.now();
        expect(findLinks(text)).toHaveLength(3000);
        expect(performance.now() - started).toBeLessThan(500);
    });

    test.each([
        ['links that brackets hold together', '(https://example.com/a),'],
        ['a word with no end', "a'"],
        ['underscores around nothing', '_'],
    ])('reading %s takes linear time', async (_name, unit) => {
        // Short enough that a regression fails within seconds, and read often enough for costRatio's floor.
        const read = (repeated: string) => {
            const text = repeated.repeat(600 / repeated.length);
            return { run: () => Array.from({ length: 5000 }, () => findLinks(text).length) };
        };

        // About 1 in one pass; 16 and up when the text is read again from each link or letter.
        expect(await costRatio(read(unit), read('https://example.com/a '))).toBeLessThan(4);
    });
});

describe('textToHtml', () => {
    test('encodes the href and the surrounding text', () => {
        expect(textToHtml('A & B: https://example.com/?x=1&y=2 <ok>')).toBe(
            '<p>A &amp; B: <a href="https://example.com/?x=1&amp;y=2">https://example.com/?x=1&amp;y=2</a> &lt;ok&gt;</p>',
        );
    });

    test('a body without links is only encoded', () => {
        expect(textToHtml('Plain "text"\n\nsecond paragraph')).toBe(
            '<p>Plain &quot;text&quot;</p><p>second paragraph</p>',
        );
    });

    test('spaces go at the end of a line and stay within one', () => {
        expect(textToHtml(' one  two \t\r\nthree  \n \nfour ')).toBe('<p>one  two<br/>three</p><p>four</p>');
    });

    test('a long run of spaces within a line costs no more than words do', async () => {
        const read = (run: string) => () => {
            for (let round = 0; round < 12_500; round++) textToHtml(`a${run}b`);
        };

        // About 1 when the run is tried once; 11 and up when it is tried again from each space.
        const ratio = await costRatio({ run: read(' '.repeat(400)) }, { run: read('a'.repeat(400)) });
        expect(ratio).toBeLessThan(4);
    });
});
