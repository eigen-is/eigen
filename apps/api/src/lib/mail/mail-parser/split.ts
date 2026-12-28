// Splits a message's raw bytes into its tree of MIME parts, each with its headers and its still-encoded body, for
// the parser to decode. Mail is written by strangers, so the split caps the size of all headers together and
// the number of parts.

import { EML_MIME } from '@workspace/lib/types/file-kinds';
import { ApiError } from '../../core/errors';
import type { PartHeaders } from './headers';
import { parseHeaders } from './headers';

// Both caps reject the parse. A delivery refuses a message over the first, and stores one over the second unread.
const MAX_HEAD_SIZE = 1024 * 1024;
const MAX_CHILD_NODES = 1000;

const LF = 0x0a;
const CR = 0x0d;
const DASH = 0x2d;

export type MimePart = {
    parent: MimePart | null;
    headers: PartHeaders;
    contentType: string;
    children: MimePart[];
    // Raw, still transfer-encoded bytes; meaningless for multipart containers.
    body: Buffer;
    // Inline message (EML_MIME) whose single child is the embedded message itself.
    embedsMessage: boolean;
};

export function splitMime(raw: Buffer): MimePart {
    // A .eml an editor saved can open with a UTF-8 BOM. Left in place it becomes part of the first header's
    // name, so that header — often the only envelope header a file carries — is silently lost.
    const bytes = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf ? raw.subarray(3) : raw;
    let pos = 0;
    let count = 0;
    let headSize = 0;

    // Where the line at `pos` ends, its terminator included; the unterminated tail is a line too. It reads byte by byte,
    // because a native search and a slice for each line are slow on a body of very short lines.
    const lineEnd = (): number => {
        let end = pos;
        while (end < bytes.length && bytes[end] !== LF) end++;
        return Math.min(end + 1, bytes.length);
    };

    const readPart = (parent: MimePart | null, parentBoundary: Buffer | null): MimePart => {
        if (++count > MAX_CHILD_NODES) throw new Error('Max allowed child nodes exceeded');

        const headStart = pos;
        let cut = false;
        while (pos < bytes.length) {
            const end = lineEnd();
            if (matchBoundary(bytes, pos, end, parentBoundary)) {
                cut = true;
                break;
            }
            const isBlank = bytes[pos] === LF || (bytes[pos] === CR && bytes[pos + 1] === LF);
            pos = end;
            if (isBlank) break;
        }
        headSize += pos - headStart;
        if (headSize > MAX_HEAD_SIZE) throw new ApiError(413, 'This message has too many headers');

        const headers = parseHeaders(bytes.subarray(headStart, pos));
        const contentType = headers.contentType.value || (parent ? '' : 'text/plain');
        const part: MimePart = {
            parent,
            headers,
            contentType,
            children: [],
            body: Buffer.alloc(0),
            embedsMessage: false,
        };
        // A header block cut short by a boundary line never got its body separator: not a part. Only the
        // root's return value is read, and nothing can cut the root.
        if (cut) return part;
        parent?.children.push(part);

        if (contentType === EML_MIME && isInlineMessage(headers)) {
            part.embedsMessage = true;
            readPart(part, parentBoundary);
            return part;
        }

        const boundaryParam = headers.contentType.params['boundary'];
        if (contentType.startsWith('multipart/') && boundaryParam) {
            readChildren(part, Buffer.from(boundaryParam), parentBoundary);
            return part;
        }

        const bodyStart = pos;
        let closed = false;
        while (pos < bytes.length && !closed) {
            const end = lineEnd();
            closed = matchBoundary(bytes, pos, end, parentBoundary) !== false;
            if (!closed) pos = end;
        }
        // A body closed by a boundary line gives up the line break that precedes the boundary.
        part.body = bytes.subarray(bodyStart, closed ? stripLineBreak(bodyStart, pos) : pos);
        return part;
    };

    // Body of a multipart: preamble, children on each delimiter, epilogue after the closing delimiter.
    // Stops at the parent's boundary line so the caller can act on it.
    const readChildren = (part: MimePart, boundary: Buffer, parentBoundary: Buffer | null): void => {
        while (pos < bytes.length) {
            const end = lineEnd();
            const own = matchBoundary(bytes, pos, end, boundary);
            if (!own && matchBoundary(bytes, pos, end, parentBoundary)) return;
            pos = end;
            if (own === 1) readPart(part, boundary);
        }
    };

    const stripLineBreak = (start: number, end: number): number => {
        if (end > start && bytes[end - 1] === LF) {
            end--;
            if (end > start && bytes[end - 1] === CR) end--;
        }
        return end;
    };

    return readPart(null, null);
}

function isInlineMessage(headers: PartHeaders): boolean {
    const encoding = headers.transferEncoding;
    return (
        (!encoding || encoding === '7bit' || encoding === '8bit' || encoding === 'binary') &&
        headers.contentDisposition.value === 'inline'
    );
}

// Reads the line from `start` to `end`: 1 = delimiter (a new part follows), 2 = closing delimiter, false = not a boundary
// line. A stray CR in front is tolerated, and no transport padding is accepted after the boundary.
function matchBoundary(bytes: Buffer, start: number, end: number, boundary: Buffer | null): 1 | 2 | false {
    if (!boundary) return false;
    const dashes = bytes[start] === CR ? start + 1 : start;
    const name = dashes + 2;
    const nameEnd = name + boundary.length;
    if (end <= nameEnd || end > nameEnd + 4) return false;
    if (bytes[dashes] !== DASH || bytes[dashes + 1] !== DASH) return false;
    for (let i = 0; i < boundary.length; i++) if (bytes[name + i] !== boundary[i]) return false;

    let tail = 0;
    for (let i = nameEnd; i < end; i++) {
        const c = bytes[i];
        if (tail === 0 && (c === CR || c === LF)) return 1;
        if (tail === 0 && c !== DASH) return false;
        if (tail === 1 && c !== DASH) return false;
        if (tail === 2 && c !== CR && c !== LF) return false;
        if (tail === 3 && c !== LF) return false;
        tail++;
    }
    return 2;
}
