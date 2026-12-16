import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { BUSY_MESSAGE, mailTransformRunner } from '../../lib/document/transform/runner';
import { parseEmlBytes, parseEmlForReader } from '../../lib/mail/mail-parse';
import { inlineCidImages, MAIL_HTML_MAX_BYTES, parseMail } from '../../lib/mail/mail-parser';
import { sanitizeForReader } from '../../lib/mail/mail-sanitize';
import { rejectionOf } from '../rejection-test-helpers';

function eml(html: string): Buffer {
    return Buffer.from(
        [
            'From: a@example.com',
            'To: b@example.com',
            'Subject: t',
            'Content-Type: text/html; charset=utf-8',
            '',
            html,
        ].join('\r\n'),
    );
}

// The index, the sync and the part routes read summary fields and attachments, never a body. Handing them
// no html at all is what makes "forgot to sanitize" impossible: there is nothing to forget.
describe('parseEmlBytes', () => {
    test('a message with a body carries no html out of the parse', async () => {
        const bytes = eml('<p>Hi</p><script>alert(1)</script>');
        const mail = await parseEmlBytes('m1', 'INBOX', bytes);

        expect(mail.html).toBeNull();
        expect(mail.htmlOmitted).toBeUndefined();
        expect(mail.subject).toBe('t');
        expect(mail.text).toContain('Hi');
    });

    test("an html-only message's snippet holds its words, not its image or link urls", async () => {
        const bytes = eml(
            '<p>Hello <a href="https://example.com/track?id=1">there</a></p><img src="https://example.com/pixel.png" alt="">',
        );
        const mail = await parseEmlBytes('m2', 'INBOX', bytes);

        expect(mail.textShort).toBe('Hello there');
    });

    test('a message whose Date header does not parse is dated now', () => {
        const bytes = Buffer.from(['From: a@example.com', 'Date: not a real date at all', '', 'Body.'].join('\r\n'));
        const mail = parseEmlBytes('m3', 'INBOX', bytes);

        expect(Math.abs(Date.now() - mail.date.getTime())).toBeLessThan(5000);
    });
});

// An HTML body with its inline images, each named by its Content-ID.
function emlWithImages(html: string, images: Record<string, string>): Buffer {
    return Buffer.from(
        [
            'From: a@example.com',
            'Subject: t',
            'Content-Type: multipart/related; boundary=B',
            '',
            '--B',
            'Content-Type: text/html',
            '',
            html,
            ...Object.entries(images).flatMap(([contentId, image]) => [
                '--B',
                'Content-Type: image/png',
                `Content-ID: <${contentId}>`,
                '',
                image,
            ]),
            '--B--',
        ].join('\r\n'),
    );
}

describe("a body's inline images", () => {
    // The reader's two steps, without the child process the first one runs in.
    const read = (bytes: Buffer) => {
        const { html, attachments } = parseMail(bytes);
        return inlineCidImages(sanitizeForReader(html ?? ''), attachments);
    };

    test('the reader gets the image at every place that names it', () => {
        const html = read(
            emlWithImages('<img src="cid:logo@x.com"> <img src="cid:logo@x.com">', { 'logo@x.com': 'PNG' }),
        );
        expect(html).toBe('<img src="data:image/png;base64,UE5H"> <img src="data:image/png;base64,UE5H">');
    });

    test.each([
        ['logo@x.com', 'logo%40x.com'],
        ['a&b', 'a&amp;b'],
        ['a&b', 'a%26b'],
        ['logo%40x.com', 'logo%40x.com'],
        ['50%&up', '50%&amp;up'],
        ['logo@x.com', 'logo&#64;x.com'],
        ['logo@x.com', 'logo&#x40;x.com'],
        ['logo@x.com', 'logo&commat;x.com'],
        ['a&b', 'a&#38;b'],
    ])('the image <%s> shows where the body writes cid:%s', (contentId, written) => {
        expect(read(emlWithImages(`<img src="cid:${written}">`, { [contentId]: 'PNG' }))).toBe(
            '<img src="data:image/png;base64,UE5H">',
        );
    });

    test.each([`style="background:url('cid:a')"`, `style='background:url("cid:a")'`])('%s shows its image', (style) => {
        expect(read(emlWithImages(`<p ${style}>x</p>`, { a: 'PNG' }))).toMatch(
            /url\((?:'|&quot;)data:image\/png;base64,UE5H(?:'|&quot;)\)/,
        );
    });

    test('a reference to no image stays as written', () => {
        expect(read(emlWithImages('<img src="cid:other@x.com">', { 'logo@x.com': 'PNG' }))).toBe(
            '<img src="cid:other@x.com">',
        );
    });

    test('an image named very many times stops being copied', () => {
        const image = 'x'.repeat(256 * 1024);
        const html = read(emlWithImages('<img src="cid:a">'.repeat(100), { a: image }));
        expect(html).toContain('<img src="data:image/png;base64,');
        expect(html).toEndWith('<img src="cid:a">');
        expect(html.length).toBeLessThan(40 * image.length);
    });

    test('a logo repeated past the limit takes no room from a photo below it', () => {
        const body = `${'<img src="cid:logo">'.repeat(60)}<img src="cid:photo">`;
        const photo = Buffer.alloc(1024 * 1024, 'y').toString();
        const html = read(emlWithImages(body, { logo: 'x'.repeat(200 * 1024), photo }));
        expect(html).toContain('<img src="cid:logo">');
        expect(html).toEndWith(`<img src="data:image/png;base64,${Buffer.from(photo).toString('base64')}">`);
    });

    test('a parse that only reads the message copies no image', () => {
        expect(parseMail(emlWithImages('<img src="cid:a">', { a: 'PNG' })).html).toBe('<img src="cid:a">');
    });
});

// A parse that runs out of memory leaves DOMPurify without a document, for which its string form is empty: a draft that
// opened as empty would be saved as empty.
test('HTML whose parse fails is an error, not an empty body', () => {
    // Past its wrapper, the one parser every jsdom window calls.
    const { implementation } = require('jsdom/lib/jsdom/living/domparsing/DOMParser-impl.js');
    const parse = spyOn(implementation.prototype, 'parseFromString').mockImplementation(() => {
        throw new RangeError('Out of memory');
    });
    try {
        expect(() => sanitizeForReader('<p>Hello</p>')).toThrow('could not be parsed');
    } finally {
        parse.mockRestore();
    }
    expect(sanitizeForReader('<!-- nothing to show -->')).toBe('');
});

describe('parseEmlForReader', () => {
    const spies: { mockRestore: () => void }[] = [];
    afterEach(() => {
        for (const spy of spies.splice(0)) spy.mockRestore();
    });
    const open = (bytes: Buffer, isDraft = false) => parseEmlForReader('m1', 'INBOX', bytes, isDraft);
    const spyOnRun = () => {
        const run = spyOn(mailTransformRunner, 'run');
        spies.push(run);
        return run;
    };

    test('hands out a sanitized body with its images in, which never cross to the child', async () => {
        const run = spyOnRun();
        const mail = await open(emlWithImages('<p>Hi</p>\n<script>x</script><img src="cid:a">', { a: 'PNG' }));
        expect(mail.html).toBe('<p>Hi</p> <img src="data:image/png;base64,UE5H">');
        expect(JSON.stringify(run.mock.calls[0]?.[0])).not.toContain('data:');
    });

    test('a message without HTML needs no child', async () => {
        const run = spyOnRun();
        const mail = await open(Buffer.from('From: a@example.com\r\n\r\nHello'));
        expect(mail).toMatchObject({ html: null, htmlOmitted: false, text: 'Hello' });
        expect(run).not.toHaveBeenCalled();
    });

    test('only HTML past the limit without its images is too large', async () => {
        const run = spyOnRun().mockResolvedValue({ ok: true, result: { html: 'cleaned' }, warnings: [] });
        const photo = `<img src="data:image/png;base64,${'A'.repeat(MAIL_HTML_MAX_BYTES)}">`;
        expect(await open(eml(`<p>Hello</p>${photo}`))).toMatchObject({ html: 'cleaned', htmlOmitted: false });
        expect(run).toHaveBeenCalledTimes(1);

        const large = await open(eml(`<p>Hello</p>${'<i>x</i>'.repeat(MAIL_HTML_MAX_BYTES / 8)}`));
        expect(large).toMatchObject({ html: null, htmlOmitted: true });
        expect(large.text).toStartWith('Hello');
        expect(run).toHaveBeenCalledTimes(1);
    });

    test('HTML that cleaning makes far larger reads as its text', async () => {
        const run = spyOnRun();
        const grows = `<p><b title="${'a'.repeat(2_000)}">Hello</p>${'<p>x</p>'.repeat(1_500)}`;
        const mail = await open(eml(grows));
        expect(mail).toMatchObject({ html: null, htmlOmitted: true });
        expect(mail.text).toStartWith('Hello');
        expect(await run.mock.results[0]?.value).toMatchObject({ ok: false, error: { code: 'transform-failed' } });
    });

    test('HTML that is large before cleaning keeps its own image', async () => {
        const photo = `<img src="data:image/png;base64,${'A'.repeat(2 * MAIL_HTML_MAX_BYTES)}">`;
        expect((await open(eml(photo))).html).toBe(photo);
    });

    // The composer would save the text it got over the draft's HTML.
    test.each(['timeout', 'out-of-memory', 'crashed', 'transform-failed'] as const)(
        'HTML whose cleaning ends in %s reads as its text, and a draft is refused',
        async (code) => {
            spyOnRun().mockResolvedValue({ ok: false, error: { code, message: code } });
            expect(await open(eml('<p>Hello</p>'))).toMatchObject({ html: null, htmlOmitted: true, text: 'Hello' });
            expect(await rejectionOf(open(eml('<p>Hello</p>'), true))).toMatchObject({ status: 422 });
        },
    );

    // The child never took the job, so its end says nothing about the message.
    test.each(['timeout', 'crashed'] as const)('a child that ends in %s as it starts is a 503', async (code) => {
        spyOnRun().mockResolvedValue({ ok: false, error: { code, message: code, beforeAck: true } });
        for (const isDraft of [false, true]) {
            const refused = await rejectionOf(open(eml('<p>Hello</p>'), isDraft));
            expect(refused).toMatchObject({ status: 503, message: BUSY_MESSAGE });
        }
    });

    test('a draft past the limit is refused', async () => {
        const large = eml('<i>x</i>'.repeat(MAIL_HTML_MAX_BYTES / 8 + 1));
        expect(await rejectionOf(open(large, true))).toMatchObject({ status: 422 });
    });

    test.each(['canceled', 'shutdown'] as const)('a job %s is a 503, never plain text', async (code) => {
        spyOnRun().mockResolvedValue({ ok: false, error: { code, message: code } });
        expect(await rejectionOf(open(eml('<p>Hello</p>')))).toMatchObject({ status: 503, message: BUSY_MESSAGE });
    });
});
