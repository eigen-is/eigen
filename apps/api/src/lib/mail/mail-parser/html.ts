// The HTML work of the mail parser: words from an HTML mail for the snippet and the search index, a readable body with
// links from a plain-text one, inline images put in place of their `cid:` links, and address lists as HTML.

import { escapeHtml, stripTagsServer } from '@workspace/lib/html';
import type { Attachment, EmailAddress } from '@workspace/lib/types/mail';
import { truncateText } from '@workspace/lib/validation';
import { decodeHTML, decodeHTMLAttribute } from 'entities';
import { findLinks } from './linkify';

// Either conversion runs on the event loop at every delivery and every open, so a longer body is cut off first.
const MAX_LENGTH = 2 * 1024 * 1024;

// The most HTML a message may hold, its inlined images aside, for a reader or a preview to show it.
export const MAIL_HTML_MAX_BYTES = 2 * 1024 * 1024;
const DATA_URI = /data:[^\s"'<>)]+/g;

// How far an HTML body may grow past one copy of each of its inline images, counted in characters.
const REPEATED_IMAGES_MAX_LENGTH = 8 * 1024 * 1024;

// No whitespace of the source is left when these go in, so each can only mean its break. `<br>` is stripTagsServer's \n.
const LINE = '\v';
const PARAGRAPH = '\f';

const PRE = /<pre(?=[\s>])[^<>]*>[\s\S]*?(?:<\/pre|$)/gi;
const TAG_OR_NEWLINE = /<[^<>]*>|\r?\n/g;
const ATTRIBUTE_WITH_GT = /="[^"<>]*>[^"<]*"|='[^'<>]*>[^'<]*'/g;
const ENTITY = /&#?[a-z\d]+;?/gi;
const PARAGRAPH_TAG = /<\/?(?:p|h[1-6]|blockquote|pre)(?=[\s/>])[^<>]*>/gi;
const LINE_TAG =
    /<\/?(?:div|ul|ol|li|dl|dt|dd|table|caption|tr|hr|center|article|section|header|footer|main|aside|nav|address|figure|figcaption|form|fieldset)(?=[\s/>])[^<>]*>/gi;
const CELL_TAG = /<\/?t[dh](?=[\s/>])[^<>]*>/gi;
const BREAKS = /\s*[\n\v\f]\s*/g;

// The words of an HTML body in its lines and paragraphs, for the snippet, the search index and a reader whose HTML
// can't be shown. It builds no tree and reads the body once per step, so no shape of it takes more than linear time.
export function htmlToText(html: string): string {
    const marked = truncateText(html, MAX_LENGTH)
        .replace(PRE, (pre) => pre.replace(TAG_OR_NEWLINE, (found) => (found.startsWith('<') ? found : '<br>')))
        .replace(ATTRIBUTE_WITH_GT, '=""')
        // stripTagsServer reads only the entities escapeHtml writes, so every other one becomes its character first.
        .replace(ENTITY, (entity) => escapeHtml(decodeHTML(entity)))
        .replace(/\s+/g, ' ')
        .replace(PARAGRAPH_TAG, PARAGRAPH)
        .replace(LINE_TAG, LINE)
        .replace(CELL_TAG, ' ');
    // Blocks that close and open together are one break, and only a `<br>` behind another break leaves an empty line.
    return stripTagsServer(marked).replace(BREAKS, (run) => {
        const breaks = run.replaceAll(' ', '');
        return breaks.includes(PARAGRAPH) || breaks.lastIndexOf('\n') > 0 ? '\n\n' : '\n';
    });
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

export function withoutDataUris(html: string): string {
    return html.replace(DATA_URI, '');
}

export function isOversizeHtml(html: string): boolean {
    return (
        Buffer.byteLength(html) > MAIL_HTML_MAX_BYTES && Buffer.byteLength(withoutDataUris(html)) > MAIL_HTML_MAX_BYTES
    );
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
    // In sanitized HTML a quote inside an attribute, such as around a background's url, is an entity.
    return html.replace(/\bcid:((?:(?!&quot;)[^'"\s]){1,256})/g, (reference, written: string) => {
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
