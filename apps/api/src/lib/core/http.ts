// The HTTP pieces routes share: cache headers and ETags, conditional requests, bounded body reads, byte ranges,
// Content-Disposition, and the type a stored file is kept under and the headers it is served back with. Routes such as
// Drive's download and embed, the mail parts and WebDAV call them on every request.

import type { DrivePath } from '@workspace/lib/types/drive';
import type { ElysiaCustomStatusResponse } from 'elysia';
import { status } from 'elysia';
import { ApiError, payloadTooLarge } from './errors';
import { readChunks } from './stream';

// Default private: these bodies are per-user, and 'public' is reserved for the unauthenticated /p/ surface.
export function setCacheHeaders(
    set: { headers: Record<string, string | number> },
    maxAgeSeconds: number,
    visibility: 'private' | 'public' = 'private',
): void {
    set.headers['Cache-Control'] = `${visibility}, max-age=${maxAgeSeconds}`;
}

// A row without a SHA-256 hash falls back to a synthetic id+mtime+size triple; the quotes are RFC 7232's.
export function computeEtag(path: Pick<DrivePath, 'hash' | 'id' | 'updatedAt' | 'size'>): string {
    const value = path.hash ?? `${path.id}-${path.updatedAt.getTime()}-${path.size}`;
    return `"${value}"`;
}

// The validator is stamped only once the body exists: an error answered with it would be stored, and every later 304 would resurrect that error.
export async function answerRevalidated<T>(
    request: Request,
    set: { headers: Record<string, string | number> },
    etag: string,
    produce: () => Promise<T>,
): Promise<T | ElysiaCustomStatusResponse<304>> {
    const ifNoneMatch = request.headers.get('if-none-match');
    const body = ifNoneMatch !== null && matchesIfNoneMatch(ifNoneMatch, etag) ? status(304) : await produce();
    set.headers['Cache-Control'] = 'private, no-cache';
    set.headers['ETag'] = etag;
    return body;
}

// The renderer's format tag rides in the ETag, so a payload or sanitizer fix answers with the new body, not a 304.
export async function answerPreview<T>(
    request: Request,
    set: { headers: Record<string, string | number> },
    path: Pick<DrivePath, 'hash' | 'id' | 'updatedAt' | 'size'>,
    format: string,
    generate: () => Promise<{ value: T; stale: boolean } | null>,
): Promise<T | ElysiaCustomStatusResponse<304>> {
    let stale = false;
    const body = await answerRevalidated(request, set, `${computeEtag(path).slice(0, -1)}-${format}"`, async () => {
        const result = await generate();
        if (!result) throw new ApiError(404, 'No preview available');
        stale = result.stale;
        return result.value;
    });
    // Stale-while-revalidate: the previous version, served while the current one regenerates, is never stored by a browser.
    if (stale) set.headers['Cache-Control'] = 'no-store';
    return body;
}

// RFC 7232 §3.1 mandates STRONG comparison: the quotes are part of the tag, so a weak `W/` validator never matches.
export function matchesIfMatch(header: string, etag: string | null): boolean {
    if (header.trim() === '*') return etag !== null;
    if (etag === null) return false;
    return header.split(',').some((raw) => raw.trim() === etag);
}

// RFC 7232 §3.2 compares weakly, so each member's `W/` prefix comes off first.
export function matchesIfNoneMatch(header: string, etag: string | null): boolean {
    if (header.trim() === '*') return etag !== null;
    if (etag === null) return false;
    return header.split(',').some((raw) => raw.trim().replace(/^W\//, '') === etag);
}

// Past maxBytes a 413. The Content-Length pre-check only rejects an honest client early: a chunked body carries no trustworthy length, so the loop's cap is the real one.
export async function readBoundedBodyBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
    const len = request.headers.get('Content-Length');
    if (len !== null && Number(len) > maxBytes) throw payloadTooLarge();
    if (!request.body) return new Uint8Array();
    const chunks: Uint8Array[] = [];
    for await (const chunk of readChunks(request.body, { maxBytes })) chunks.push(chunk);
    return new Uint8Array(Bun.concatArrayBuffers(chunks));
}

// Lenient UTF-8 decode. An XML body stays bytes for parseXml, which reads the encoding it declares. Null past
// maxBytes, as a DAV PUT answers its own 413 with the precondition in its body.
export async function readBoundedBody(request: Request, maxBytes: number): Promise<string | null> {
    try {
        return new TextDecoder().decode(await readBoundedBodyBytes(request, maxBytes));
    } catch (error) {
        if (error instanceof ApiError && error.status === 413) return null;
        throw error;
    }
}

// RFC 7233 single byte-range: 'unsatisfiable' is the caller's 416, null its full 200 body.
export function parseByteRange(
    rangeHeader: string | null,
    size: number,
): { start: number; end: number } | 'unsatisfiable' | null {
    if (!rangeHeader) return null;
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
    // §3.1: an unparseable Range is ignored, not rejected; only a parsed range we cannot serve is a 416.
    if (!match) return null;
    const startStr = match[1];
    const endStr = match[2];
    if (startStr === '' && endStr === '') return null;
    // A last-pos before its first-pos is an invalid spec, which also means "ignore" (RFC 9110 §14.1.1).
    if (startStr !== '' && endStr !== '' && Number(startStr) > Number(endStr)) return null;
    if (size === 0) return 'unsatisfiable';
    // "bytes=-N" is the last N bytes, "bytes=N-" runs to EOF.
    const start = startStr === '' ? Math.max(0, size - Number(endStr)) : Number(startStr);
    const end = endStr === '' || startStr === '' ? size - 1 : Math.min(Number(endStr), size - 1);
    if (start < 0 || start > end || start >= size) return 'unsatisfiable';
    return { start, end };
}

// Content-Length only binds for an in-memory body: Bun derives it from a BunFile and sends a stream chunked.
export async function rangeResponse(
    headers: Record<string, string>,
    size: number,
    range: string | null,
    source: {
        slice: (start: number, end: number) => BodyInit | Promise<BodyInit>;
        full: () => BodyInit | Promise<BodyInit>;
    },
): Promise<Response> {
    const parsed = parseByteRange(range, size);
    if (parsed === 'unsatisfiable') {
        return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
    }
    if (parsed) {
        return new Response(await source.slice(parsed.start, parsed.end + 1), {
            status: 206,
            headers: {
                ...headers,
                'Content-Length': String(parsed.end - parsed.start + 1),
                'Content-Range': `bytes ${parsed.start}-${parsed.end}/${size}`,
            },
        });
    }
    return new Response(await source.full(), { status: 200, headers: { ...headers, 'Content-Length': String(size) } });
}

export function contentDisposition(type: 'attachment' | 'inline', fileName: string): string {
    // A client writes this name to disk: no separator or control character survives, and a clamped name may end in a lone surrogate.
    const name =
        fileName
            .toWellFormed()
            .replace(/[/\\]|\p{Cc}/gu, '_')
            .replace(/^\.+$/, '') || 'download';
    const ascii = name.replace(/[^\x20-\x7E]/g, '_');
    if (ascii === name) {
        return `${type}; filename="${ascii.replace(/"/g, '_')}"`;
    }
    return `${type}; filename="${ascii.replace(/"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

// One `type/subtype` of RFC 9110 token characters, then parameters with no comma: a browser reads a comma list as
// several types and takes the last, so `image/png, text/html` is no image.
const MEDIA_TYPE = /^([!#$%&'*+.^_`|~0-9a-z-]+\/[!#$%&'*+.^_`|~0-9a-z-]+)\s*(?:;[^,]*)?$/;

function mediaTypeEssence(mimeType: string): string | null {
    return MEDIA_TYPE.exec(mimeType.trim().toLowerCase())?.[1] ?? null;
}

// The type a new file is stored under, from what a client or a sender said: its bare `type/subtype`, or the binary
// default for anything that is not one media type.
export function cleanMediaType(mimeType: string): string {
    return mediaTypeEssence(mimeType) ?? 'application/octet-stream';
}

// The types a browser shows inline without running anything the file says. Any `+xml` type is a document whose
// `<?xml-stylesheet?>` runs XSLT, an SVG among them.
function isInertInline(mimeType: string): boolean {
    const essence = mediaTypeEssence(mimeType);
    if (essence === null || essence.endsWith('+xml')) return false;
    return (
        essence === 'application/pdf' ||
        essence === 'text/plain' ||
        essence.startsWith('image/') ||
        essence.startsWith('audio/') ||
        essence.startsWith('video/')
    );
}

// Stored bytes shown inline come from the apps' own origin, so anything but an inert type gets the sandbox CSP, or
// its script would run with the viewer's session. nosniff keeps the browser to the type the header names.
export function servedFileHeaders(mimeType: string, disposition: 'attachment' | 'inline'): Record<string, string> {
    if (disposition === 'attachment' || isInertInline(mimeType)) return { 'X-Content-Type-Options': 'nosniff' };
    return { 'Content-Security-Policy': "sandbox; default-src 'none'", 'X-Content-Type-Options': 'nosniff' };
}
