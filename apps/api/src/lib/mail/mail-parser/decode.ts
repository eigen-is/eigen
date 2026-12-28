// Turns the body of a MIME part into bytes and text: transfer encoding, format=flowed and charset. The mail parser reads
// every text part through it. A text preview of an attachment decodes the charset its sender declared here too.

import iconv from 'iconv-lite';
import libmime from 'libmime';
import libqp from 'libqp';
import type { PartHeaders } from './headers';

export function decodeTransfer(body: Buffer, encoding: string): Buffer {
    if (encoding === 'base64') return Buffer.from(body.toString('latin1'), 'base64');
    if (encoding === 'quoted-printable') return libqp.decode(body.toString('latin1'));
    return body;
}

// Text bodies: transfer decoding, format=flowed unwrapping, charset to string, CRLF to LF. The unwrapping and UTF-7 cost
// many times what the rest does, so a text `fitsSlow` refuses keeps its wrapped lines and its UTF-7 codes.
export function decodeText(body: Buffer, headers: PartHeaders, fitsSlow: (size: number) => boolean): string {
    let bytes = decodeTransfer(body, headers.transferEncoding);
    const { params } = headers.contentType;
    const charset = params['charset'] || 'utf-8';
    const isFlowed = params['format']?.toLowerCase().trim() === 'flowed';
    const isRefused = (isFlowed || isUtf7(charset)) && !fitsSlow(bytes.length);
    if (isFlowed && !isRefused) {
        const delSp = params['delsp']?.toLowerCase().trim() === 'yes';
        bytes = Buffer.from(libmime.decodeFlowed(bytes.toString('latin1'), delSp), 'latin1');
    }
    const text = isUtf7(charset) && isRefused ? bytes.toString() : decodeCharset(bytes, charset);
    return text.replaceAll('\r\n', '\n');
}

// Every spelling iconv-lite takes for UTF-7 or for IMAP's own form of it.
function isUtf7(charset: string): boolean {
    return /utf7/i.test(charset.replace(/[^a-z0-9]/gi, ''));
}

export function decodeCharset(bytes: Buffer, charset: string): string {
    const label = charset.trim().toLowerCase();
    if (['ascii', 'usascii', 'utf8'].includes(label.replace(/[^a-z0-9]+/g, ''))) return bytes.toString();
    // iconv-lite lacks iso-2022-jp; Bun's TextDecoder covers it.
    if (/^jis|^iso-?2022-?jp/.test(label)) return new TextDecoder('iso-2022-jp').decode(bytes);
    return iconv.encodingExists(label) ? iconv.decode(bytes, label) : bytes.toString();
}
