// The HTML work of the mail parser: words from an HTML mail for the snippet and the search index, a readable body with
// links from a plain-text one, inline images put in place of their `cid:` links, and address lists as HTML.

import { escapeHtml } from '@workspace/lib/html';
import type { Attachment, EmailAddress } from '@workspace/lib/types/mail';
import { truncateText } from '@workspace/lib/validation';
import { decodeHTMLAttribute } from 'entities';
import { compile } from 'html-to-text';
import { findLinks } from './linkify';

// Either conversion runs on the event loop at every delivery and every open, so a longer body is cut off first.
const MAX_LENGTH = 2 * 1024 * 1024;

// How far an HTML body may grow past one copy of each of its inline images, counted in characters.
const REPEATED_IMAGES_MAX_LENGTH = 8 * 1024 * 1024;

// The words alone, for the snippet and the search index. A quote's or list's prefix on every line at every level would
// also let nested ones outgrow the mail.
const wordsOf = compile({
    selectors: [
        { selector: 'img', format: 'skip' },
        { selector: 'a', options: { ignoreHref: true } },
        { selector: 'hr', format: 'lineBreak' },
        { selector: 'li', format: 'block', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },
        ...['blockquote', 'ol', 'ul', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((selector) => ({
            selector,
            format: 'block',
        })),
    ],
    // The converter recurses per element, and text nested deeper than any real mail would overflow the stack.
    limits: { maxDepth: 500, ellipsis: '' },
});

export function htmlToText(html: string): string {
    return wordsOf(truncateText(html, MAX_LENGTH));
}

export function textToHtml(str: string): string {
    const body = linkifyText(truncateText(str, MAX_LENGTH))
        .replace(/\r?\n/g, '\n')
        .trim()
        // The lookbehind tries a run of spaces once, not again from each space in it.
        .replace(/(?<![ \t])[ \t]+$/gm, '')
        .replace(/\n\n+/g, '</p><p>')
        .replace(/\n/g, '<br/>');
    return `<p>${body}</p>`;
}

function linkifyText(str: string): string {
    const parts: string[] = [];
    let last = 0;
    for (const { start, end, href } of findLinks(str)) {
        parts.push(
            escapeHtml(str.slice(last, start)),
            `<a href="${escapeHtml(href)}">${escapeHtml(str.slice(start, end))}</a>`,
        );
        last = end;
    }
    parts.push(escapeHtml(str.slice(last)));
    return parts.join('');
}

// Puts an inline image in place of each `cid:` reference to it. Only a repeat can meet the limit, and then stays as it is.
export function inlineCidImages(html: string, attachments: Attachment[]): string {
    const images = new Map<string, { dataUri: string; placed: boolean }>();
    for (const { contentId, contentType, content } of attachments) {
        if (!contentId || images.has(contentId) || !/^image\/\w+$/i.test(contentType)) continue;
        const dataUri = `data:${contentType};base64,${Buffer.from(content).toString('base64')}`;
        images.set(contentId, { dataUri, placed: false });
    }
    let repeatsLeft = REPEATED_IMAGES_MAX_LENGTH;
    return html.replace(/\bcid:([^'"\s]{1,256})/g, (reference, written: string) => {
        const image = images.get(written) ?? images.get(decodeReference(written));
        if (!image) return reference;
        if (image.placed) {
            if (image.dataUri.length > repeatsLeft) return reference;
            repeatsLeft -= image.dataUri.length;
        }
        image.placed = true;
        return image.dataUri;
    });
}

// A `cid:` URL writes its id percent-encoded (RFC 2392), and an attribute may write any character of it as an entity.
function decodeReference(written: string): string {
    const url = decodeHTMLAttribute(written);
    try {
        return decodeURIComponent(url);
    } catch {
        return url; // a bare %
    }
}

export function addressesHtml(list: EmailAddress[]): string {
    return list
        .map((entry) => {
            let str = '<span class="mp_address_group">';
            if (entry.name)
                str += `<span class="mp_address_name">${escapeHtml(entry.name)}${entry.group ? ': ' : ''}</span>`;
            if (entry.address) {
                const link = `<a href="mailto:${escapeHtml(entry.address)}" class="mp_address_email">${escapeHtml(entry.address)}</a>`;
                str += entry.name ? ` &lt;${link}&gt;` : link;
            }
            if (entry.group) str += `${addressesHtml(entry.group)};`;
            return `${str}</span>`;
        })
        .join(', ');
}
