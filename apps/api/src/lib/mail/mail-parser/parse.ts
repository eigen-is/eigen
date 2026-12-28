// Eigen's own mail parser: from a message's raw bytes to its body as text and HTML, its attachments and its header
// fields. Its contract is a golden corpus. Callers such as the mail store and the `.eml` preview read through it.

import { formatDayMonth, formatTime } from '@workspace/lib/date';
import { escapeHtml } from '@workspace/lib/html';
import { IMIP_METHODS } from '@workspace/lib/types/calendar';
import { isIcsFile } from '@workspace/lib/types/file-kinds';
import type { AddressObject, Attachment, ParsedMail } from '@workspace/lib/types/mail';
import { isCalendarPart } from '@workspace/lib/types/mail';
import { truncateText } from '@workspace/lib/validation';
import libmime from 'libmime';
import { timeSync } from '../../../utils/timing';
import { decodeText, decodeTransfer } from './decode';
import { addressesHtml, htmlToText, textToHtml } from './html';
import type { MimePart } from './split';
import { splitMime } from './split';

// Parts rendered into the message body when inline; everything else is an attachment.
const TEXT_TYPES = new Set(['text/plain', 'text/html', 'message/delivery-status']);

// What each conversion between text and HTML reads of one message, and the slow decodings together. They run on the event
// loop at every delivery and every open, so the parts of a message share it.
const CONVERTED_MAX_LENGTH = 2 * 1024 * 1024;

// RFC 2045 token: the sender writes the charset and it ends up in a Content-Type header.
const CHARSET_TOKEN = /^[\w.:+-]+$/;

// Cuts the texts it gets, in turn, to one length in all.
function sharedLimit(max: number): (text: string) => string {
    let left = max;
    return (text) => {
        const kept = truncateText(text, left);
        left -= kept.length;
        return kept;
    };
}

// Whether a text still fits in one length for all of them. One that doesn't takes nothing.
function sharedBudget(max: number): (size: number) => boolean {
    let left = max;
    return (size) => {
        if (size > left) return false;
        left -= size;
        return true;
    };
}

export function parseMail(bytes: Buffer): ParsedMail {
    return timeSync('parseMail', () => parseBytes(bytes));
}

function parseBytes(bytes: Buffer): ParsedMail {
    const root = splitMime(bytes);
    const attachments: Attachment[] = [];
    const calendarBodies: Attachment[] = [];
    const bodies = new Map<MimePart, string>();
    const fitsSlow = sharedBudget(CONVERTED_MAX_LENGTH);
    let hasText = false;
    let hasHtml = false;

    const collect = (part: MimePart): void => {
        if (!part.embedsMessage && !part.contentType.startsWith('multipart/')) {
            const { headers, contentType } = part;
            const declared = headers.contentDisposition.value;
            const inline = declared ? declared === 'inline' : TEXT_TYPES.has(contentType);

            if (inline && TEXT_TYPES.has(contentType)) {
                bodies.set(part, decodeText(part.body, headers, fitsSlow));
                if (contentType === 'text/html') hasHtml = true;
                else hasText = true;
            } else {
                const filename =
                    libmime.decodeWords(
                        headers.contentDisposition.params['filename'] || headers.contentType.params['name'] || '',
                    ) || undefined;
                const content = decodeTransfer(part.body, headers.transferEncoding);
                const charset = headers.contentType.params['charset'];
                const attachment: Attachment = {
                    contentType:
                        contentType === 'application/octet-stream' && filename
                            ? libmime.detectMimeType(filename)
                            : contentType,
                    filename,
                    index: attachments.length,
                    content,
                    size: content.length,
                    contentId: headers.contentId?.replace(/^<|>$/g, '').trim(),
                    ...(charset && CHARSET_TOKEN.test(charset) && { charset }),
                };
                if (isCalendarPart(attachment)) {
                    const method = headers.contentType.params['method']?.toUpperCase();
                    const calendarMethod = IMIP_METHODS.find((known) => known === method);
                    if (calendarMethod) attachment.calendarMethod = calendarMethod;
                    if (declared !== 'attachment') calendarBodies.push(attachment);
                }
                attachments.push(attachment);
            }
        }
        for (const child of part.children) collect(child);
    };

    const text: string[] = [];
    const html: string[] = [];
    const limitHtml = sharedLimit(CONVERTED_MAX_LENGTH);
    const limitText = sharedLimit(CONVERTED_MAX_LENGTH);

    // An inline forwarded message shows its own envelope above its body.
    const renderMessageMeta = (headers: MimePart['headers']): void => {
        const rows: { key: string; text: string; html: string }[] = [];
        const addressRow = (key: string, value: AddressObject | AddressObject[] | undefined): void => {
            const single = Array.isArray(value) ? value.at(-1) : value;
            if (single) rows.push({ key, text: single.text, html: addressesHtml(single.value) });
        };
        addressRow('From', headers.from);
        if (headers.subject !== undefined) {
            rows.push({
                key: 'Subject',
                text: headers.subject,
                html: `<strong>${escapeHtml(headers.subject)}</strong>`,
            });
        }
        if (headers.date) {
            // The server knows no reader's zone, so the time names UTC.
            const date = `${formatDayMonth(headers.date, { year: true, timeZone: 'UTC' })}, ${formatTime(headers.date, 'UTC')} UTC`;
            rows.push({ key: 'Date', text: date, html: date });
        }
        addressRow('To', headers.to);
        addressRow('Cc', headers.cc);
        addressRow('Bcc', headers.bcc);

        if (hasHtml) {
            const cells = rows.map(
                (row) => `<tr><td class="mp_head_key">${row.key}:</td><td class="mp_head_value">${row.html}</td></tr>`,
            );
            html.push(`<table class="mp_head">${cells.join('\n')}</table>`);
        }
        if (hasText || hasHtml) text.push(`\n${rows.map((row) => `${row.key}: ${row.text}`).join('\n')}\n`);
    };

    const render = (part: MimePart, alternative: boolean): void => {
        if (part.parent?.embedsMessage) renderMessageMeta(part.headers);
        const body = bodies.get(part);
        if (body) {
            if (part.contentType === 'text/html') {
                if (!alternative || !hasText) text.push(htmlToText(limitHtml(body)));
                html.push(body);
            } else {
                text.push(body);
                if (!alternative && hasHtml) html.push(textToHtml(limitText(body)));
            }
        }
        const inAlternative = alternative || part.contentType === 'multipart/alternative';
        for (const child of part.children) render(child, inAlternative);
    };

    collect(root);
    render(root, false);

    // A calendar body is the invite card's only while a calendar file repeats it. Alone, as Outlook sends it, the
    // body is the one file to save or import.
    const calendarFile = attachments.some(
        (part) => !calendarBodies.includes(part) && isIcsFile(part.contentType, part.filename ?? ''),
    );
    if (calendarFile) for (const part of calendarBodies) part.invitationBody = true;

    const { headers } = root;
    return {
        attachments,
        html: html.length ? html.join('<br/>\n') : null,
        text: text.length ? text.join('\n') : undefined,
        subject: headers.subject,
        date: headers.date,
        from: headers.from,
        to: headers.to,
        cc: headers.cc,
        bcc: headers.bcc,
        replyTo: headers.replyTo,
        messageId: headers.messageId,
        inReplyTo: headers.inReplyTo,
        repliedToId: headers.repliedToId,
        references: headers.references,
        authenticationResults: headers.authenticationResults,
        spam: headers.spam,
        returnPath: headers.returnPath,
        automated: headers.automated,
    };
}
