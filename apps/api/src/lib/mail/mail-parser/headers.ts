// Reads the headers of one MIME part into typed fields: addresses, dates, content type and the threading headers. The
// sender writes all of it, so nothing here trusts a value. The part splitter calls it for every part of a message.

import { extname } from 'node:path';
import { domainToUnicode } from 'node:url';
import type { AddressObject, EmailAddress, ParsedMail } from '@workspace/lib/types/mail';
import libmime from 'libmime';
import type { Address } from 'nodemailer/lib/addressparser';
import addressparser from 'nodemailer/lib/addressparser';

export const REPLIED_TO_HEADER = 'X-Eigen-Replied-To';
const SPAM_HEADER = 'X-Eigen-Spam';

export type StructuredValue = { value: string; params: Record<string, string> };

export type PartHeaders = Pick<
    ParsedMail,
    | 'subject'
    | 'date'
    | 'from'
    | 'to'
    | 'cc'
    | 'bcc'
    | 'replyTo'
    | 'messageId'
    | 'inReplyTo'
    | 'references'
    | 'repliedToId'
> & {
    contentType: StructuredValue;
    contentDisposition: StructuredValue;
    transferEncoding: string;
    contentId: string | undefined;
    // Raw `Authentication-Results` values in document order — the MTA prepends its own on receipt.
    authenticationResults: string[];
    // The date the topmost `Received` header ends in, after its last `;`: the last server's stamp.
    receivedDate: Date | undefined;
    // rspamd's verdict, `X-Eigen-Spam: Yes`. Our MTA strips every copy a sender wrote before rspamd adds its own.
    spam: boolean;
};

type HeaderLine = { key: string; value: string };

// A name of printable ASCII, as RFC 5322 has it, and space and tab as the only whitespace. Postfix reads a line the same
// way, so a header it strips, such as a forged Authentication-Results, can't reach us written with a no-break space.
// The 0xA0 byte also ends a UTF-8 character, such as à or Š, so a Unicode trim would cut a value that ends in one.
// The value's trailing space and tab are cut by trimSpaceAndTab, since a regex that does it scans a long run of spaces
// once per space, and a sender can write one.
const HEADER_LINE = /^[ \t]*([!-9;-~]+)[ \t]*:[ \t]*(.*)$/;

// A display name made only of B-encoded words may decode to a full "Name <addr>" that needs re-parsing.
const ENCODED_WORDS_ONLY = /^(=\?([^?]+)\?[Bb]\?[^?]*\?=)(\s*=\?([^?]+)\?[Bb]\?[^?]*\?=)*$/;

export function parseHeaders(head: Buffer): PartHeaders {
    const lines = headerLines(head);
    const first = (key: string) => lines.find((line) => line.key === key);
    const last = (key: string) => lines.findLast((line) => line.key === key && line.value !== '')?.value;
    const addresses = (key: string) =>
        lines.filter((line) => line.key === key).map((line) => parseAddresses(line.value));
    const oneOrMany = (list: AddressObject[]) => (list.length > 1 ? list : list.at(0));

    const contentDisposition = structured(first('content-disposition')?.value ?? '');
    const contentTypeLine = first('content-type');
    const contentType = structured(contentTypeLine ? contentTypeLine.value : defaultContentType(contentDisposition));

    const dateLine = lines.findLast((line) => line.key === 'date');
    const date = dateLine && parseDate(dateLine.value);
    const receivedLine = first('received')?.value;
    const receivedDate = receivedLine?.includes(';')
        ? parseDate(receivedLine.slice(receivedLine.lastIndexOf(';') + 1))
        : undefined;
    const subject = last('subject');
    const messageId = last('message-id');
    const inReplyTo = last('in-reply-to');
    const repliedToId = last(REPLIED_TO_HEADER.toLowerCase());
    const references = lines
        .filter((line) => line.key === 'references')
        .flatMap((line) => libmime.decodeWords(line.value).split(/\s+/).filter(Boolean).map(messageIdFormat));
    const authenticationResults = lines
        .filter((line) => line.key === 'authentication-results')
        .map((line) => line.value);

    return {
        authenticationResults,
        contentType,
        contentDisposition,
        // The mechanism is the value's first token; a regex that strips comments runs in quadratic time on a sender's '('.
        transferEncoding:
            first('content-transfer-encoding')
                ?.value.match(/^[\w-]*/)?.[0]
                .toLowerCase() ?? '',
        contentId: last('content-id'),
        subject: subject && libmime.decodeWords(subject),
        date,
        receivedDate,
        spam: first(SPAM_HEADER.toLowerCase())?.value.toLowerCase() === 'yes',
        from: addresses('from').at(-1),
        replyTo: addresses('reply-to').at(-1),
        to: oneOrMany(addresses('to')),
        cc: oneOrMany(addresses('cc')),
        bcc: oneOrMany(addresses('bcc')),
        messageId: messageId && messageIdFormat(libmime.decodeWords(messageId)),
        inReplyTo: inReplyTo && messageIdFormat(libmime.decodeWords(inReplyTo)),
        repliedToId: repliedToId && libmime.decodeWords(repliedToId),
        references: references.length > 1 ? references : references.at(0),
    };
}

// Unfolds continuation lines, then splits `Key: value` per logical line. Header bytes are read as
// latin1 so the split is byte-exact; each value is then re-decoded from UTF-8.
function headerLines(head: Buffer): HeaderLine[] {
    const logical: string[] = [];
    // The head ends where the part splitter found its blank line, so a trailing line break leaves an empty line that
    // no header matches, and no trim is needed.
    for (const line of head.toString('latin1').split(/\r?\n/)) {
        if (logical.length && (line.startsWith(' ') || line.startsWith('\t'))) {
            logical[logical.length - 1] += `\r\n${line}`;
        } else {
            logical.push(line);
        }
    }

    const lines: HeaderLine[] = [];
    for (const [i, logicalLine] of logical.entries()) {
        // mbox `From ` / HTTP `POST ` envelope line, not a header
        if (i === 0 && /^(From|POST) /i.test(logicalLine)) continue;
        const match = HEADER_LINE.exec(logicalLine.replace(/(?:\r?\n|\r)[ \t]*/g, ' '));
        if (match) {
            lines.push({
                key: match[1].toLowerCase(),
                value: Buffer.from(trimSpaceAndTab(match[2]), 'latin1').toString(),
            });
        }
    }
    return lines;
}

function trimSpaceAndTab(value: string): string {
    let end = value.length;
    while (end > 0 && (value[end - 1] === ' ' || value[end - 1] === '\t')) end--;
    return value.slice(0, end);
}

function parseDate(value: string): Date | undefined {
    const date = new Date(value.trim());
    return Number.isNaN(date.getTime()) ? undefined : date;
}

function structured(value: string): StructuredValue {
    const parsed = libmime.parseHeaderValue(value);
    return { value: (parsed.value || '').toLowerCase().trim(), params: parsed.params };
}

// No Content-Type header: infer from the disposition filename's extension, else by disposition.
function defaultContentType({ value, params }: StructuredValue): string {
    const extension = extname(params['filename'] ?? '').slice(1);
    if (extension) return libmime.detectMimeType(extension);
    return value === 'attachment' ? 'application/octet-stream' : 'text/plain';
}

function messageIdFormat(id: string): string {
    return `${id.startsWith('<') ? '' : '<'}${id}${id.endsWith('>') ? '' : '>'}`;
}

function parseAddresses(value: string): AddressObject {
    const list = decodeAddresses(addressparser(value));
    return { value: list, text: addressesText(list) };
}

function decodeAddresses(parsed: Address[]): EmailAddress[] {
    const result: EmailAddress[] = [];
    const hidden: Address[] = [];
    for (const entry of parsed) {
        if (entry.group === undefined && !entry.address && ENCODED_WORDS_ONLY.test(entry.name.trim())) {
            hidden.push(...addressparser(libmime.decodeWords(entry.name.trim())));
        } else {
            result.push(decodeAddress(entry));
        }
    }
    for (const entry of hidden) result.push(decodeAddress(entry));
    return result;
}

function decodeAddress(entry: Address): EmailAddress {
    const name = libmime.decodeWords(entry.name.trim());
    if (entry.group !== undefined) return { name, group: decodeAddresses(entry.group) };
    const at = entry.address.lastIndexOf('@');
    const unicodeDomain = /@xn--/.test(entry.address) ? domainToUnicode(entry.address.slice(at + 1)) : '';
    return { name, address: unicodeDomain ? entry.address.slice(0, at + 1) + unicodeDomain : entry.address };
}

function addressesText(list: EmailAddress[]): string {
    return list
        .map((entry) => {
            let str = entry.name ? `"${entry.name}"${entry.group ? ': ' : ''}` : '';
            if (entry.address) str += entry.name ? ` <${entry.address}>` : entry.address;
            if (entry.group) str += `${addressesText(entry.group)};`;
            return str;
        })
        .join(', ');
}
