import { describe, expect, test } from 'bun:test';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import { updateServerConfig } from '../../lib/config/server-config';
import { buildAttachmentUrl, renderEigenEmail } from '../../lib/mailer/mail-template';

describe('renderEigenEmail', () => {
    test('renders title in an h2', () => {
        const html = renderEigenEmail({ title: 'Hello', bodyHtml: '<p>body</p>' });
        expect(html).toContain('<h2');
        expect(html).toContain('Hello');
        expect(html).toContain('<p>body</p>');
    });

    test('draws a blank line of the body, which a mail client gives no height without a line break', () => {
        const html = renderEigenEmail({ title: 'T', bodyHtml: '<p>a</p><p></p><p>b</p>' });
        expect(html).toContain('<p>a</p><p><br></p><p>b</p>');
    });

    test('escapes title', () => {
        const html = renderEigenEmail({ title: '<script>x</script>', bodyHtml: '' });
        expect(html).not.toContain('<script>x</script>');
        expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    });

    test('emits banner when present', () => {
        const html = renderEigenEmail({ title: 'T', bodyHtml: '', banner: 'Updated' });
        expect(html).toContain('Updated');
        expect(html).toMatch(/background:\s*#fce8e6/);
    });

    test('omits banner when absent', () => {
        const html = renderEigenEmail({ title: 'T', bodyHtml: '' });
        expect(html).not.toMatch(/background:\s*#fce8e6/);
    });

    test('emits attachment pills when present', () => {
        const html = renderEigenEmail({
            title: 'T',
            bodyHtml: '',
            links: [{ name: 'doc', href: 'http://localhost:3006/docs/doc/u1/m1/p1' }],
        });
        expect(html).toContain('Open doc →');
        expect(html).toMatch(/svg/i); // paperclip
        expect(html).toContain('target="_blank"'); // open eigen doc in a new tab
        expect(html).toContain('rel="noopener noreferrer"');
    });

    test('emits footer line when present', () => {
        const html = renderEigenEmail({ title: 'T', bodyHtml: '', footerLine: 'From Alice' });
        expect(html).toContain('From Alice');
    });

    test('autolinks bare http(s) URLs in body so admin plaintext templates render clickable', () => {
        const html = renderEigenEmail({
            title: 'T',
            bodyHtml: 'Click https://eigen.is/space/signup?token=abc to continue',
        });
        expect(html).toContain('<a href="https://eigen.is/space/signup?token=abc"');
        expect(html).toMatch(/>https:\/\/eigen\.is\/space\/signup\?token=abc<\/a>/);
    });

    test.each([
        ['the full stop of its sentence', 'https://eigen.is/a?token=abc', '.'],
        ['a closing bracket it did not open', 'https://eigen.is/a', ').'],
        ['an escaped quote', 'https://eigen.is/a', '&quot; or &#39;b&#39;'],
        ['an escaped angle bracket', 'https://eigen.is/a', '&gt;, then'],
        ['the full stop after query parameters', 'https://eigen.is/a?b=1&amp;c=2', '. Then'],
        ['nothing, when it ends in an ampersand', 'https://eigen.is/a?b=1&amp;', ' then'],
        ['the comma after an ampersand', 'https://eigen.is/a?b=1&amp;', ', then'],
    ])('a link in the body ends before %s', (_name, url, rest) => {
        const html = renderEigenEmail({ title: 'T', bodyHtml: `Join here: ${url}${rest}` });
        expect(html).toContain(`Join here: <a href="${url}" style="color:#1a73e8">${url}</a>${rest}`);
    });

    test('does not double-wrap URLs that already sit inside an anchor', () => {
        const html = renderEigenEmail({
            title: 'T',
            bodyHtml: '<a href="https://eigen.is">https://eigen.is</a>',
        });
        // The anchor tag should appear exactly once — no nested <a><a>...</a></a>.
        expect(html.match(/<a\s/g)?.length).toBe(1);
    });
});

describe('buildAttachmentUrl', () => {
    const ownerId = '7OEwianTfhULu6iG8wQz4G2dO5G2w0B4';
    const id = '3f2c9c1e-7a10-4b1f-9d7e-2a1c0b9e8f7a';
    const ref = (driveType: AttachmentReference['driveType']): AttachmentReference => ({
        type: 'reference',
        ownerId,
        mountId: 'default',
        id,
        name: 'x',
        driveType,
        mimeType: 'x/y',
    });

    test("only a guest's link carries the address, not a member's on a sign-in provider's domain", async () => {
        const domain = `sso-${crypto.randomUUID()}.com`;
        await updateServerConfig({ memberDomains: { [domain]: true } });
        expect(buildAttachmentUrl(ref('doc'), 'jan@other.org')).toContain('email=jan%40other.org');
        expect(buildAttachmentUrl(ref('doc'), `jan@${domain}`)).not.toContain('email=');
    });

    test('names the owner, mount and id in the app that opens the document', () => {
        const path = `${ownerId}/default/${id}`;
        expect(buildAttachmentUrl(ref('doc'))).toEndWith(`/docs/doc/${path}`);
        expect(buildAttachmentUrl(ref('stickies'))).toEndWith(`/stickies/board/${path}`);
        expect(buildAttachmentUrl(ref('slides'))).toEndWith(`/slides/slide/${path}`);
        expect(buildAttachmentUrl(ref('sheets'))).toEndWith(`/sheets/sheet/${path}`);
        expect(buildAttachmentUrl(ref('vector'))).toEndWith(`/vector/vector/${path}`);
        expect(buildAttachmentUrl(ref('chat'))).toEndWith(`/chat/${path}`);
        expect(buildAttachmentUrl(ref('folder'))).toEndWith(`/drive/fs/${path}`);
    });
});
