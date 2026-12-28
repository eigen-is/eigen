import { describe, expect, test } from 'bun:test';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { parseMail } from '../../lib/mail/mail-parser';

const PLAIN_EMAIL = [
    'From: sender@example.com',
    'To: recipient@example.com',
    'Subject: Test Subject',
    'Date: Mon, 01 Jan 2024 12:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Hello, this is a test email body.',
].join('\r\n');

const HTML_EMAIL = [
    'From: sender@example.com',
    'To: recipient@example.com',
    'Subject: HTML Test',
    'Date: Mon, 01 Jan 2024 12:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<html><body><p>Hello <b>World</b></p></body></html>',
].join('\r\n');

const MULTIPART_EMAIL = [
    'From: Alice <alice@example.com>',
    'To: Bob <bob@example.com>',
    'Subject: Multipart Test',
    'Date: Mon, 01 Jan 2024 12:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="boundary123"',
    '',
    '--boundary123',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'This is the text part.',
    '--boundary123',
    'Content-Type: application/octet-stream',
    'Content-Disposition: attachment; filename="test.bin"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('binary file content').toString('base64'),
    '--boundary123--',
].join('\r\n');

const MULTI_RECIPIENT_EMAIL = [
    'From: sender@example.com',
    'To: alice@example.com, bob@example.com',
    'Cc: charlie@example.com',
    'Subject: Group Email',
    'Date: Mon, 01 Jan 2024 12:00:00 +0000',
    'Content-Type: text/plain',
    '',
    'Hello group.',
].join('\r\n');

describe('Mail Parser', () => {
    describe('parseMail', () => {
        test('parses plain text email', () => {
            const mail = parseMail(Buffer.from(PLAIN_EMAIL));

            expect(mail.subject).toBe('Test Subject');
            expect(mail.text).toContain('Hello, this is a test email body.');
            expect(mail.from?.value[0].address).toBe('sender@example.com');
            const to = Array.isArray(mail.to) ? mail.to.flatMap((a) => a.value) : (mail.to?.value ?? []);
            expect(to.map((a) => a.address)).toEqual(['recipient@example.com']);
        });

        test('parses HTML email', () => {
            const mail = parseMail(Buffer.from(HTML_EMAIL));

            expect(mail.subject).toBe('HTML Test');
            expect(mail.html).toContain('<p>Hello <b>World</b></p>');
        });

        test('parses multipart email with attachment', () => {
            const mail = parseMail(Buffer.from(MULTIPART_EMAIL));

            expect(mail.subject).toBe('Multipart Test');
            expect(mail.text).toContain('This is the text part.');
            expect(mail.attachments).toHaveLength(1);

            const att = mail.attachments[0];
            expect(att.filename).toBe('test.bin');
            expect(att.contentType).toBe('application/octet-stream');
            expect(Buffer.from(att.content).toString()).toBe('binary file content');
        });

        test('parses multiple recipients', () => {
            const mail = parseMail(Buffer.from(MULTI_RECIPIENT_EMAIL));

            expect(mail.subject).toBe('Group Email');
            const toAddresses = Array.isArray(mail.to) ? mail.to.flatMap((a) => a.value) : (mail.to?.value ?? []);
            expect(toAddresses).toHaveLength(2);
            expect(toAddresses[0].address).toBe('alice@example.com');
            expect(toAddresses[1].address).toBe('bob@example.com');

            const ccAddresses = Array.isArray(mail.cc) ? mail.cc.flatMap((a) => a.value) : (mail.cc?.value ?? []);
            expect(ccAddresses).toHaveLength(1);
            expect(ccAddresses[0].address).toBe('charlie@example.com');
        });

        test('parses date header', () => {
            const mail = parseMail(Buffer.from(PLAIN_EMAIL));
            expect(mail.date).toEqual(new Date('2024-01-01T12:00:00Z'));
        });
    });
});

const CALENDAR_EMAIL = [
    'From: organizer@example.com',
    'To: attendee@example.com',
    'Subject: Invitation: Meeting',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="cal-boundary"',
    '',
    '--cal-boundary',
    'Content-Type: text/plain',
    '',
    'You are invited to a meeting.',
    '--cal-boundary',
    'Content-Type: text/calendar; method=REQUEST; charset=utf-8',
    'Content-Disposition: attachment; filename="invite.ics"',
    '',
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    'UID:test@example.com',
    'SUMMARY:Meeting',
    'DTSTART:20260415T100000Z',
    'DTEND:20260415T110000Z',
    'END:VEVENT',
    'END:VCALENDAR',
    '--cal-boundary--',
].join('\r\n');

test('parses calendarMethod from text/calendar attachment', () => {
    const mail = parseMail(Buffer.from(CALENDAR_EMAIL));

    const calAtt = mail.attachments.find((a) => a.contentType.startsWith('text/calendar'));
    expect(calAtt?.calendarMethod).toBe('REQUEST');
});

test('non-calendar attachments have no calendarMethod', () => {
    const mail = parseMail(Buffer.from(MULTIPART_EMAIL));
    expect(mail.attachments[0].calendarMethod).toBeUndefined();
});

// #14 — a boundary line may carry a lone leading CR (raw `\n\r--boundary`): it is a 1-byte prefix, not
// half a CRLF. Over-advancing past it missed a valid boundary → mis-split multipart (attachment absorbed
// into text, raw MIME leaked).
describe('#14 boundary line with a bare-CR prefix', () => {
    test('a lone leading CR still delimits the part', () => {
        const bytes = Buffer.from(
            'Content-Type: multipart/mixed; boundary="boundary123"\r\n' +
                '\r\n' +
                '--boundary123\r\n' +
                'Content-Type: text/plain\r\n' +
                '\r\n' +
                'first' +
                '\n\r--boundary123\r\n' +
                'Content-Type: text/plain\r\n' +
                '\r\n' +
                'second\r\n' +
                '--boundary123--\r\n',
            'binary',
        );
        expect(parseMail(bytes).text).toBe('first\nsecond');
    });

    test('bare-CR separator before the 2nd boundary keeps the attachment (end-to-end)', () => {
        const att = Buffer.from('binary file content').toString('base64');
        const bytes = Buffer.from(
            'From: Alice <alice@example.com>\r\n' +
                'To: Bob <bob@example.com>\r\n' +
                'Subject: Multipart Test\r\n' +
                'MIME-Version: 1.0\r\n' +
                'Content-Type: multipart/mixed; boundary="boundary123"\r\n' +
                '\r\n' +
                '--boundary123\r\n' +
                'Content-Type: text/plain; charset=utf-8\r\n' +
                '\r\n' +
                'This is the text part.' +
                // Bare CR before the 2nd boundary (raw ...\n\r--boundary...): the mis-split trigger.
                '\n\r' +
                '--boundary123\r\n' +
                'Content-Type: application/octet-stream\r\n' +
                'Content-Disposition: attachment; filename="test.bin"\r\n' +
                'Content-Transfer-Encoding: base64\r\n' +
                '\r\n' +
                `${att}\r\n` +
                '--boundary123--\r\n',
            'binary',
        );
        const mail = parseMail(bytes);

        expect(mail.attachments).toHaveLength(1);
        const attachment = mail.attachments[0];
        expect(attachment.filename).toBe('test.bin');
        expect(Buffer.from(attachment.content).toString()).toBe('binary file content');
        expect(mail.text ?? '').toContain('This is the text part.');
        expect(mail.text ?? '').not.toContain('octet-stream');
    });
});

describe('A UTF-8 BOM in front of the headers', () => {
    test('the first header is still read', () => {
        const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(PLAIN_EMAIL)]);
        const mail = parseMail(bytes);

        expect(mail.from?.value[0].address).toBe('sender@example.com');
        expect(mail.subject).toBe('Test Subject');
        expect(mail.text).toContain('Hello, this is a test email body.');
    });
});

describe('Header names and values are read as RFC 5322 writes them', () => {
    const withHeader = (line: Buffer) =>
        Buffer.concat([Buffer.from('From: sender@example.com\r\n'), line, Buffer.from(`\r\n${PLAIN_EMAIL}`)]);

    // Postfix strips a forged Authentication-Results by its ASCII name, so a name only we read as one would get past it.
    test('a name with a no-break space beside it is not that header', () => {
        for (const line of [
            Buffer.concat([Buffer.from('Authentication-Results'), Buffer.from([0xa0]), Buffer.from(': x; dkim=pass')]),
            Buffer.concat([Buffer.from([0xa0]), Buffer.from('Authentication-Results: x; dkim=pass')]),
        ]) {
            expect(parseMail(withHeader(line)).authenticationResults).toEqual([]);
        }
    });

    // A lone 0xA0 is no UTF-8, so it reads back as U+FFFD, and the authserv-id check finds no ASCII name in front.
    test('a value keeps a 0xA0 byte at its start', () => {
        const line = Buffer.concat([Buffer.from('Authentication-Results: '), Buffer.from([0xa0]), Buffer.from('x;')]);
        expect(parseMail(withHeader(line)).authenticationResults).toEqual([`${String.fromCharCode(0xfffd)}x;`]);
    });

    // The last byte of a UTF-8 à is 0xA0, which a Unicode trim of the latin1 text takes for a space.
    test('a subject that ends in à keeps it', () => {
        const mail = parseMail(Buffer.from(PLAIN_EMAIL.replace('Subject: Test Subject', 'Subject: Voilà')));
        expect(mail.subject).toBe('Voilà');
    });

    test('a space before the colon still names the header', () => {
        const mail = parseMail(Buffer.from(PLAIN_EMAIL.replace('Subject: Test Subject', 'Subject : Spaced')));
        expect(mail.subject).toBe('Spaced');
    });
});

describe('The domain of an address reads as people write it', () => {
    test.each([
        ['Zoe@xn--mnchen-3ya.de', 'zoe@münchen.de'],
        ['Zoe@XN--MNCHEN-3YA.DE', 'zoe@münchen.de'],
        ['Zoe@mail.xn--mnchen-3ya.de', 'zoe@mail.münchen.de'],
        ['xn--zoe@Example.COM', 'xn--zoe@Example.COM'],
        // Mail to it doesn't go to münchen.de, so it isn't shown as that.
        ['Zoe@xn--mnchen-3ya.de/evil.com', 'zoe@xn--mnchen-3ya.de/evil.com'],
        ['Zoe@xn--mnchen-3ya.de?.evil.com', 'zoe@xn--mnchen-3ya.de?.evil.com'],
        ['Zoe@xn--mnchen-3ya.de#.evil.com', 'zoe@xn--mnchen-3ya.de#.evil.com'],
    ])('%s shows as %s', (written, shown) => {
        const mail = parseMail(Buffer.from(PLAIN_EMAIL.replace('sender@example.com', written)));
        expect(mail.from?.value).toEqual([{ name: '', address: shown }]);
    });
});

describe('A header any sender writes parses in linear time', () => {
    // Delivery parses on the API's one thread. A run four times as long costs about four times as much when parsing is
    // linear, and sixteen times when it is quadratic.
    const parseCost = (header: string, run: string, length: number, rounds: number) => {
        const bytes = Buffer.from(`From: a@example.com\r\n${header}: x${run.repeat(length)}y\r\n\r\nbody`);
        return {
            run: () => {
                for (let i = 0; i < rounds; i++) parseMail(bytes);
            },
        };
    };

    // A bare CR costs more to unfold than a letter, so it needs fewer rounds to clear costRatio's floor.
    test.each([
        ['Subject', ' ', 1000],
        ['Subject', '\r', 100],
        ['Content-Transfer-Encoding', '(', 1000],
        ['X-Auto-Response-Suppress', ' ', 1000],
        ['Return-Path', '<', 1000],
    ])('a %s with a long run of %j', async (header, run, rounds) => {
        const ratio = await costRatio(parseCost(header, run, 80_000, rounds), parseCost(header, run, 20_000, rounds));
        expect(ratio).toBeLessThan(8);
    });
});

// Delivery makes the text on the API's one thread, so it reads only the start of a body past a cap. The HTML stays whole.
describe('The text of a very large HTML mail', () => {
    test('multi-MB single-line HTML body still parses; derived text is bounded', () => {
        const huge = 'A'.repeat(6 * 1024 * 1024);
        const bytes = Buffer.from(
            'From: sender@example.com\r\n' +
                'Subject: Huge HTML\r\n' +
                'MIME-Version: 1.0\r\n' +
                'Content-Type: text/html; charset=utf-8\r\n' +
                '\r\n' +
                `<div>${huge}</div>`,
            'binary',
        );
        const mail = parseMail(bytes);

        // Not rejected — the whole email stays readable (the maxHtmlLengthToParse footgun would 500).
        expect(mail.html).toBe(`<div>${huge}</div>`);
        // The derived text stays under the ~2 MB cap.
        expect((mail.text ?? '').length).toBeLessThan(3 * 1024 * 1024);
    });
});

describe('The text of an HTML mail is its words', () => {
    const textOf = (html: string) =>
        parseMail(Buffer.from(`From: a@example.com\r\nContent-Type: text/html\r\n\r\n${html}`)).text;

    test.each([
        [
            'a quote',
            '<p>Yes</p><blockquote><p>Lunch?</p><p>Noon</p></blockquote><p>Ann</p>',
            'Yes\n\nLunch?\n\nNoon\n\nAnn',
        ],
        [
            'a list',
            '<p>Bring</p><ul><li>bread</li><li>milk<ol><li>whole</li></ol></li></ul>',
            'Bring\n\nbread\nmilk\nwhole',
        ],
        ['a heading', '<h1>Big News</h1><p>We moved</p>', 'Big News\n\nWe moved'],
        ['a rule', 'above<hr>below', 'above\nbelow'],
        [
            'words at unclosed and unspaced blocks',
            'a<div>b</div>c<p>d<p>e<ul><li>f<li>g</ul>',
            'a\nb\nc\n\nd\n\ne\nf\ng',
        ],
        ['a table', '<table><tr><th>Tea<th>Cup<tr><td>1</td><td>2</td></tr></table>', 'Tea Cup\n1 2'],
        [
            'lines a composer writes as blocks',
            '<div>Hi</div><div><br clear="all"></div><div>one<br>two</div><div>three</div>',
            'Hi\n\none\ntwo\nthree',
        ],
        ['source wrapped by the sender', '<p>one\r\n   two\r\nthree</p>', 'one two three'],
        [
            'preformatted lines',
            '<pre>one\n<a\nhref="x">two</a>\n\nthree</pre>four\nfive',
            'one\ntwo\n\nthree\n\nfour five',
        ],
        ['entities', '<p>Caf&eacute;&nbsp;&#8211; R&D &amp;lt; &lt;b&gt; &#60;i&#62;</p>', 'Café – R&D &lt; <b> <i>'],
        ['a bare < and >', '<p>a < b and c > d</p>', 'a < b and c > d'],
        ['a > in an attribute', `<img alt="50 > 40"><a title='x > y'>link</a>`, 'link'],
        [
            'what Outlook adds',
            '<!--[if mso]><p>for Word</p><![endif]--><style><!-- p{} --></style><p>Hi<o:p></o:p></p><![if !mso]>all<![endif]>',
            'Hi\n\nall',
        ],
    ])('%s', (_name, html, text) => {
        expect(textOf(html)).toBe(text);
    });

    test.each(['<blockquote>x', '<ul><li>x', '<ol><li>x', '<hr>', '<table><tr><td>x'])(
        '%s many times over gives no more text than the mail holds',
        (tag) => {
            const html = tag.repeat(400);
            expect(textOf(html)?.length).toBeLessThanOrEqual(html.length);
        },
    );

    test('a body nested very deep keeps its words', () => {
        expect(textOf(`Hello<div>${'<blockquote>'.repeat(20_000)}deep`)).toBe('Hello\n\ndeep');
    });

    // The reader falls back to the text where the HTML can't be shown.
    test.each(['mixed', 'related', 'alternative'])('an HTML body alone in a multipart/%s has text', (type) => {
        const bytes = Buffer.from(
            [
                'From: a@example.com',
                `Content-Type: multipart/${type}; boundary=B`,
                '',
                '--B',
                'Content-Type: text/html',
                '',
                '<p>Hello</p>',
                '--B',
                'Content-Type: image/png',
                '',
                'PNG',
                '--B--',
            ].join('\r\n'),
        );
        expect(parseMail(bytes).text).toBe('Hello');
    });

    // Four times the body takes about four times as long when no step reads it again, and sixteen when one does.
    test('tags closed by others take linear time', async () => {
        const cost = (count: number) => {
            const bytes = Buffer.from(
                `From: a@example.com\r\nContent-Type: text/html\r\n\r\n${'<a>'.repeat(count)}${'</b>'.repeat(count)}`,
            );
            return {
                run: () => {
                    for (let i = 0; i < 40; i++) parseMail(bytes);
                },
            };
        };
        expect(await costRatio(cost(40_000), cost(10_000))).toBeLessThan(8);
    });
});

describe('A message of many parts', () => {
    const MIB = 1024 * 1024;
    const mixed = (...parts: [type: string, body: string][]) =>
        Buffer.from(
            [
                'From: a@example.com',
                'Content-Type: multipart/mixed; boundary=B',
                '',
                ...parts.flatMap(([type, body]) => ['--B', `Content-Type: ${type}`, '', body]),
                '--B--',
            ].join('\r\n'),
        );

    // The conversions run on the event loop, so what they read is bounded for the message, not for each part.
    test('its HTML parts share one limit on the text made of them', () => {
        const { text } = parseMail(mixed(['text/html', 'a'.repeat(1.5 * MIB)], ['text/html', 'b'.repeat(1.5 * MIB)]));
        expect(text).toBe(`${'a'.repeat(1.5 * MIB)}\n${'b'.repeat(0.5 * MIB)}`);
    });

    test('its plain parts share one limit on the HTML made of them', () => {
        const plain = (letter: string): [string, string] => ['text/plain', letter.repeat(1.5 * MIB)];
        const { html } = parseMail(mixed(['text/html', 'Hi'], plain('a'), plain('b')));
        expect(html).toBe(`Hi<br/>\n<p>${'a'.repeat(1.5 * MIB)}</p><br/>\n<p>${'b'.repeat(0.5 * MIB)}</p>`);
    });

    test('a plain footer shows below a body with a large photo in it', () => {
        const photo = `<img src="data:image/png;base64,${'A'.repeat(2 * MIB)}">`;
        const { html } = parseMail(mixed(['text/html', photo], ['text/plain', 'Unsubscribe']));
        expect(html).toEndWith('<p>Unsubscribe</p>');
    });
});

describe('An inline forwarded message', () => {
    test('its Date row reads day-month-year on a 24-hour UTC clock', () => {
        const bytes = Buffer.from(
            [
                'From: alice@example.com',
                'Subject: Fwd: Plans',
                'MIME-Version: 1.0',
                'Content-Type: multipart/mixed; boundary="outer"',
                '',
                '--outer',
                'Content-Type: text/html; charset=utf-8',
                '',
                '<p>See below.</p>',
                '--outer',
                'Content-Type: message/rfc822',
                'Content-Disposition: inline',
                '',
                'From: carol@example.com',
                'Subject: Plans',
                'Date: Sat, 14 Nov 2026 16:42:11 +0100',
                'Content-Type: text/plain; charset=utf-8',
                '',
                'The original.',
                '--outer--',
            ].join('\r\n'),
        );
        const mail = parseMail(bytes);

        expect(mail.text).toContain('Date: 14 Nov 2026, 15:42 UTC\n');
        expect(mail.html).toContain('<td class="mp_head_value">14 Nov 2026, 15:42 UTC</td>');
    });

    test('its envelope stands in the text of a message that is HTML alone', () => {
        const bytes = Buffer.from(
            [
                'From: alice@example.com',
                'Content-Type: multipart/mixed; boundary="outer"',
                '',
                '--outer',
                'Content-Type: text/html',
                '',
                '<p>See below.</p>',
                '--outer',
                'Content-Type: message/rfc822',
                'Content-Disposition: inline',
                '',
                'Subject: Plans',
                'Content-Type: text/html',
                '',
                '<p>The original.</p>',
                '--outer--',
            ].join('\r\n'),
        );
        expect(parseMail(bytes).text).toBe('See below.\n\nSubject: Plans\n\nThe original.');
    });

    test('one with an unparseable Date header shows no Date row', () => {
        const bytes = Buffer.from(
            [
                'From: alice@example.com',
                'Subject: Fwd: Plans',
                'MIME-Version: 1.0',
                'Content-Type: multipart/mixed; boundary="outer"',
                '',
                '--outer',
                'Content-Type: text/html; charset=utf-8',
                '',
                '<p>See below.</p>',
                '--outer',
                'Content-Type: message/rfc822',
                'Content-Disposition: inline',
                '',
                'From: carol@example.com',
                'Subject: Plans',
                'Date: not a real date at all',
                'Content-Type: text/plain; charset=utf-8',
                '',
                'The original.',
                '--outer--',
            ].join('\r\n'),
        );
        const mail = parseMail(bytes);

        expect(mail.text).toContain('Subject: Plans\n');
        expect(mail.text).not.toContain('Date:');
        expect(mail.html).not.toContain('Date:');
    });
});

describe('The headers an away reply reads', () => {
    const withHeaders = (...lines: string[]) => parseMail(Buffer.from([...lines, PLAIN_EMAIL].join('\r\n')));

    test('the return path is the address in the topmost Return-Path, which our MTA writes', () => {
        expect(withHeaders('Return-Path: <bounce@example.com>').returnPath).toBe('bounce@example.com');
        expect(withHeaders('Return-Path: <>').returnPath).toBe('');
        expect(withHeaders().returnPath).toBeUndefined();
    });

    test('a return path keeps a bracket its quoted local part holds', () => {
        expect(withHeaders('Return-Path: <"victim@example.com>"@evil.com>').returnPath).toBe(
            '"victim@example.com>"@evil.com',
        );
    });

    test('a Return-Path the sender wrote below ours is ignored', () => {
        const mail = withHeaders('Return-Path: <>', 'Return-Path: <forged@example.com>');
        expect(mail.returnPath).toBe('');
    });

    test.each([
        ['Auto-Submitted: auto-replied', true],
        ['Auto-Submitted: auto-generated', true],
        ['Auto-Submitted: No', false],
        ['List-Id: <news.example.com>', true],
        ['List-Unsubscribe: <mailto:leave@example.com>', true],
        ['Precedence: bulk', true],
        ['Precedence: List', true],
        ['Precedence: junk', true],
        ['Precedence: first-class', false],
        ['X-Auto-Response-Suppress: All', true],
        ['X-Auto-Response-Suppress: DR, OOF', true],
        ['X-Auto-Response-Suppress: DR, RN', false],
    ])('%s makes the mail automated: %p', (line, automated) => {
        expect(withHeaders(line).automated).toBe(automated);
    });

    test('a person writing by hand is not automated', () => {
        expect(withHeaders().automated).toBe(false);
    });
});

describe('The slow decodings of a message share one limit, and no text is lost past it', () => {
    const HALF = 1024 * 1024;
    const textOf = (params: string, bodies: string[]) => {
        const parts = bodies.map((body) => `--B\r\nContent-Type: text/plain; ${params}\r\n\r\n${body}\r\n`);
        const head = 'From: a@example.com\r\nContent-Type: multipart/mixed; boundary=B\r\n\r\n';
        return parseMail(Buffer.from(`${head}${parts.join('')}--B--\r\n`)).text;
    };

    test.each([
        ['utf-7', '+AOk-'],
        ['UTF7', '+AOk-'],
        ['utf-7:1997', '+AOk-'],
        ['unicode-1-1-utf-7', '+AOk-'],
        ['utf-7-imap', '&AOk-'],
    ])('%s past the limit shows its codes', (charset, code) => {
        const long = `${code} ${'x'.repeat(HALF + 1)}`;
        const text = textOf(`charset="${charset}"`, [long, long, code]);
        expect(text?.split('\n').map((line) => line.slice(0, 7))).toEqual(['\u00e9 xxxxx', `${code} x`, '\u00e9']);
    });

    test('a flowed UTF-7 text counts once', () => {
        const text = textOf('charset=utf-7; format=flowed', [`+AOk- \r\n${'x'.repeat(HALF + 1)}`]);
        expect(text?.slice(0, 4)).toBe('\u00e9 xx');
    });

    test('a flowed text past the limit keeps its wrapped lines', () => {
        const text = textOf('format=flowed', [`one \r\ntwo${'x'.repeat(2 * HALF)}`, 'one \r\ntwo']);
        expect(text?.replace(/x+/, '')).toBe('one \ntwo\none two');
    });
});

describe('A boundary counts only as a line of its own', () => {
    test('dashes within a line and a longer name', () => {
        const mail = [
            'From: a@example.com',
            'Content-Type: multipart/mixed; boundary=B',
            '',
            'preamble --B',
            '--Bx',
            '--B',
            'Content-Type: text/plain',
            '',
            '',
            'a --B',
            '--Bx',
            '-- ',
            '--B',
            'Content-Type: text/plain',
            '',
            'second',
            '--B--',
            'epilogue',
        ].join('\r\n');
        expect(parseMail(Buffer.from(mail)).text).toBe('\na --B\n--Bx\n-- \nsecond');
    });
});

describe('The headers of a message and its parts share one limit', () => {
    const mailOf = (count: number, headLength: number) => {
        const part = `--B\r\n${'X: '.padEnd(headLength, 'x')}\r\n\r\nbody\r\n`;
        return Buffer.from(`Content-Type: multipart/mixed; boundary=B\r\n\r\n${part.repeat(count)}--B--`);
    };

    test('900 parts with ordinary headers read', () => {
        expect(parseMail(mailOf(900, 1000)).text?.split('\n')).toHaveLength(900);
    });

    test('parts whose headers pass it together are refused', () => {
        expect(() => parseMail(mailOf(3, 400_000))).toThrow('This message has too many headers');
    });
});
