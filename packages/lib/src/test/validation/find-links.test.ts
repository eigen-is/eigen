import { describe, expect, test } from 'bun:test';
import { findLinks, findWebLinks } from '../../validation';
import { costRatio } from '../cost-ratio';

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
        'bob!x@example.com',
        '_bob@example.com',
        'müller@example.com',
        'josé@example.com',
        'иван@пример.рф',
        'info@example.xn--p1ai',
    ])('%s links whole, bare and after mailto:', (address) => {
        expect(hrefs(`Mail '${address}', or *${address}*.`)).toEqual([`mailto:${address}`, `mailto:${address}`]);
        expect(hrefs(`mailto:${address}`)).toEqual([`mailto:${address}`]);
    });

    test('a mailto: address links with its subject, and one with an apostrophe without', () => {
        expect(hrefs('<mailto:r&d@example.com?subject=Hi>')).toEqual(['mailto:r&d@example.com?subject=Hi']);
        expect(hrefs("<mailto:sean.o'brien@example.com?subject=Hi>")).toEqual(["mailto:sean.o'brien@example.com"]);
    });

    test.each([
        'o’brien@example.com',
        'bob@example.com_old',
        "bob@example.com's",
        'old_bob@example.com_',
        '_bob@example.com_',
        '"bob smith"@example.com',
        'bob@mail.example.com-old',
        'bob@example.みんな',
        'bob@192.168.1.1',
        'bob@@example.com',
        `${'a'.repeat(250)}@example.com`,
    ])('%s makes no link, since only a part of it could', (address) => {
        expect(findLinks(`Mail ${address} today`)).toEqual([]);
    });

    test.each([
        ['<bob@example.com>', ['bob@example.com']],
        ['(bob@example.com)', ['bob@example.com']],
        ['“bob@example.com”', ['bob@example.com']],
        ['"bob@example.com".', ['bob@example.com']],
        ['E-mail:bob@example.com', ['bob@example.com']],
        ['to=bob@example.com', ['bob@example.com']],
        ['Is it bob@example.com?', ['bob@example.com']],
        ['**bob@example.com** or `ann@example.com`', ['bob@example.com', 'ann@example.com']],
        ['[bob@example.com](mailto:bob@example.com)', ['bob@example.com', 'bob@example.com']],
        ['Name|bob@example.com|Phone', ['bob@example.com']],
        ['tel.123/bob@example.com', ['bob@example.com']],
        ['(info@example.com),(sales@example.com)', ['info@example.com', 'sales@example.com']],
        [
            'info@example.com;sales@example.com/ann@example.com',
            ['info@example.com', 'sales@example.com', 'ann@example.com'],
        ],
        ['メールはinfo@example.comまで', ['info@example.com']],
    ])('the address in %s links without what is around it', (text, addresses) => {
        expect(hrefs(text)).toEqual(addresses.map((address) => `mailto:${address}`));
        expect(linked(text).map((address) => address.replace('mailto:', ''))).toEqual(addresses);
    });

    test('www. hosts get an http:// href; bare domains are not guessed', () => {
        expect(findLinks('Docs: www.example.com/docs#top, not example.com or mail.example.com')).toEqual([
            { start: 6, end: 30, href: 'http://www.example.com/docs#top' },
        ]);
    });

    test('a Bluesky handle is a whole domain behind an @; an e-mail address is never also a handle', () => {
        expect(
            findLinks('Follow @reinder.bsky.social. Mail hello@example.com, not @@nope.example or foo@@bar'),
        ).toEqual([
            { start: 7, end: 27, href: 'https://bsky.app/profile/reinder.bsky.social' },
            { start: 34, end: 51, href: 'mailto:hello@example.com' },
        ]);
        expect(findLinks('Hi @John, @Override or @types/node, @ann@example.social')).toEqual([]);
    });

    test('a web address starts anywhere, a www. host only where no host or address is being written', () => {
        expect(linked('xhttps://example.com/a foo.www.example.com ann@www.example.com "www.example.com"')).toEqual([
            'https://example.com/a',
            'ann@www.example.com',
            'www.example.com',
        ]);
    });

    test.each(['mailto:.', 'https://)', 'http://...', 'mailto:bob@.', 'mailto:?subject=Hi', 'www.', 'www...'])(
        '%s has no address to link',
        (text) => {
            expect(findLinks(`(${text} `)).toEqual([]);
        },
    );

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

    test('a body full of addresses links in linear time', async () => {
        const pair = 'a@example.com b@example.com ';
        const read = (pairs: number, rounds: number) => () => {
            for (let round = 0; round < rounds; round++) findLinks(pair.repeat(pairs));
        };
        expect(findLinks(pair.repeat(1600))).toHaveLength(3200);

        // About 1, as both read the same number of addresses; about 16 when a link costs the length of its text.
        const ratio = await costRatio({ run: read(1600, 100) }, { run: read(100, 1600) });
        expect(ratio).toBeLessThan(4);
    });

    test.each([
        ['links that brackets hold together', '(https://example.com/a),'],
        ['a word with no end', "a'"],
        ['underscores around nothing', '_'],
        ['full stops around nothing', '.'],
        ['mailto: with no address', 'mailto:'],
        ['a handle with no end', '@a.'],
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

describe('findWebLinks', () => {
    test.each([
        [
            'both schemes, in any case',
            'http://a.example HTTPS://b.example/x',
            ['http://a.example', 'HTTPS://b.example/x'],
        ],
        ['no other scheme', 'javascript:alert(1) data:text/html,x ftp://a.example mailto:a@example.com', []],
        ['no www. host, email address or handle', 'www.example.com a@example.com @reinder.bsky.social', []],
        ['no scheme without an address', 'https:// and https://. and https://)', []],
        [
            'an address in angle brackets, as Teams writes it',
            'Join <https://teams.example/l/1>',
            ['https://teams.example/l/1'],
        ],
        [
            'an address right behind other text',
            '@https://a.example/1 _https://a.example_ 123https://a.example',
            ['https://a.example/1', 'https://a.example_', 'https://a.example'],
        ],
        [
            'an address inside another, which stays one link',
            'www.b.example/?u=https://a.example https://b.example/?u=https://a.example',
            ['https://a.example', 'https://b.example/?u=https://a.example'],
        ],
        ['an address between line breaks', 'one\nhttps://example.com/a\r\ntwo', ['https://example.com/a']],
    ])('%s', (_name, text, expected) => {
        const links = findWebLinks(text);
        expect(links.map((link) => link.href)).toEqual(expected);
        expect(links.map((link) => text.slice(link.start, link.end))).toEqual(expected);
    });
});
