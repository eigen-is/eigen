import { describe, expect, test } from 'bun:test';
import { parseEmlBytes, parseEmlForReader } from '../../lib/mail/mail-parse';
import { parseMail } from '../../lib/mail/mail-parser';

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
    const read = (bytes: Buffer) => parseEmlForReader('m1', 'INBOX', bytes, false).html ?? '';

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
