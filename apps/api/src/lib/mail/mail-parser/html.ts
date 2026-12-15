// The HTML work of the mail parser: words from an HTML mail for the snippet and the search index, a readable body with
// links from a plain-text one, inline images put in place of their `cid:` links, and address lists as HTML.

import { escapeHtml } from '@workspace/lib/html';
import type { EmailAddress } from '@workspace/lib/types/mail';
import { truncateText } from '@workspace/lib/validation';
import { convert } from 'html-to-text';
import { findLinks } from './linkify';

// Both derivations (html→text in htmlToText, text→html in textToHtml) run synchronously on the shared event
// loop, on every message open and every sync pass, so a multi-MB body is a DoS lever. Only the derived output
// is cut off past this cap; the stored source part is never touched.
const HTML_TEXT_MAX_LENGTH = 2 * 1024 * 1024;

export type CidImage = { cid: string; contentType: string; content: Buffer };

// The words alone: this text is the snippet and the search index, where a tracking pixel's or a link's url is noise.
const HTML_TO_TEXT_OPTIONS = {
    selectors: [
        { selector: 'img', format: 'skip' },
        { selector: 'a', options: { ignoreHref: true } },
    ],
};

export function htmlToText(html: string): string {
    return convert(truncateText(html, HTML_TEXT_MAX_LENGTH), HTML_TO_TEXT_OPTIONS);
}

export function textToHtml(str: string): string {
    const body = linkifyText(truncateText(str, HTML_TEXT_MAX_LENGTH))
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

// Rewrites `cid:` references to the matching inline image into data URIs.
export function inlineCidImages(html: string, images: CidImage[]): string {
    return html.replace(/\bcid:([^'"\s]{1,256})/g, (match, cid: string) => {
        const image = images.find((img) => img.cid === cid && /^image\/[\w]+$/i.test(img.contentType));
        return image ? `data:${image.contentType};base64,${image.content.toString('base64')}` : match;
    });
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
