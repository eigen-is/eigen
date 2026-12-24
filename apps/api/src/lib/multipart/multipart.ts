// Reads a multipart/form-data request, such as a Drive upload or a mail attachment, and yields its parts as
// events while the bytes come in, so a large file is never held in memory. It supports what a browser, fetch
// or curl sends, and answers a body or header it can't read with a 400. Derived from
// @mjackson/multipart-parser (MIT © Michael Jackson), which buffers each part whole.

import { ApiError } from '../core/errors';
import type { PartialTailSearchFunction, SearchFunction } from './buffer-search';
import { createPartialTailSearch, createSearch } from './buffer-search';

export class MultipartParseError extends ApiError {
    public constructor(message: string) {
        super(400, message);
        this.name = 'MultipartParseError';
    }
}

export class MaxFileSizeExceededError extends MultipartParseError {
    public constructor(maxFileSize: number) {
        super(`File size exceeds maximum allowed size of ${maxFileSize} bytes`);
        this.name = 'MaxFileSizeExceededError';
    }
}

export type MultipartEvent =
    | { type: 'part'; name?: string; filename?: string; mediaType?: string }
    | { type: 'chunk'; data: Uint8Array }
    | { type: 'end'; size: number };

const MAX_HEADER_SIZE = 8 * 1024;
// The RFC 2046 limit. The search for a boundary can cost its length for every byte of the body.
const MAX_BOUNDARY_LENGTH = 70;

const StateStart = 0;
const StateAfterBoundary = 1;
const StateHeader = 2;
const StateBody = 3;
const StateDone = 4;

const findDoubleNewline = createSearch('\r\n\r\n');
const decoder = new TextDecoder();

// A browser writes a quote or line break in a name as %22, %0D or %0A and leaves a backslash as it is. An older curl
// writes a quote as \", so that counts as one only where a closing quote still follows.
const NAME_PARAM = /(?:^|;)\s*name\s*=\s*(?:"((?:\\"|[^"])*)"|([^;\s]*))/i;
const FILENAME_PARAM = /(?:^|;)\s*filename\s*=\s*(?:"((?:\\"|[^"])*)"|([^;\s]*))/i;

function dispositionParam(value: string, param: RegExp): string | undefined {
    const match = param.exec(value);
    const quoted = match?.[1];
    if (quoted === undefined) return match?.[2];
    return quoted
        .replace(/\\"|%22/g, '"')
        .replaceAll('%0D', '\r')
        .replaceAll('%0A', '\n');
}

function parsePartHeader(header: Uint8Array): Extract<MultipartEvent, { type: 'part' }> {
    const event: Extract<MultipartEvent, { type: 'part' }> = { type: 'part' };

    for (const line of decoder.decode(header).split('\r\n')) {
        const colon = line.indexOf(':');
        if (colon === -1) continue;
        const headerName = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();

        if (headerName === 'content-disposition') {
            event.name = dispositionParam(value, NAME_PARAM);
            event.filename = dispositionParam(value, FILENAME_PARAM);
        } else if (headerName === 'content-type') {
            event.mediaType = value.split(';')[0].trim().toLowerCase() || undefined;
        }
    }

    return event;
}

class MultipartParser {
    readonly #maxFileSize: number;
    readonly #openingBoundary: Uint8Array;
    readonly #findBoundary: SearchFunction;
    readonly #findPartialTailBoundary: PartialTailSearchFunction;
    readonly #boundaryLength: number;

    #state = StateStart;
    #buffer: Uint8Array | null = null;
    #partSize = 0;

    public constructor(boundary: string, maxFileSize: number) {
        this.#maxFileSize = maxFileSize;
        this.#openingBoundary = new TextEncoder().encode(`--${boundary}`);
        this.#findBoundary = createSearch(`\r\n--${boundary}`);
        this.#findPartialTailBoundary = createPartialTailSearch(`\r\n--${boundary}`);
        this.#boundaryLength = 4 + boundary.length;
    }

    public *write(chunk: Uint8Array): Generator<MultipartEvent, void, unknown> {
        // Epilogue after the closing boundary is ignored per RFC 2046.
        if (this.#state === StateDone) return;

        if (this.#buffer !== null) {
            const joined = new Uint8Array(this.#buffer.length + chunk.length);
            joined.set(this.#buffer, 0);
            joined.set(chunk, this.#buffer.length);
            chunk = joined;
            this.#buffer = null;
        }

        const chunkLength = chunk.length;
        let index = 0;

        // Retained bytes below use slice() not subarray(): #buffer is held across the
        // await between chunks, so it must own its bytes, not view the network buffer.
        while (true) {
            if (this.#state === StateBody) {
                if (chunkLength - index < this.#boundaryLength) {
                    this.#buffer = chunk.slice(index);
                    break;
                }

                const boundaryIndex = this.#findBoundary(chunk, index);

                if (boundaryIndex === -1) {
                    // No boundary; hold back a potential partial boundary at the chunk's tail
                    // and emit the rest of the body bytes.
                    const partialTailIndex = this.#findPartialTailBoundary(chunk);
                    const bodyEnd = partialTailIndex === -1 ? chunkLength : partialTailIndex;
                    if (bodyEnd > index) yield this.#chunkEvent(chunk.subarray(index, bodyEnd));
                    if (partialTailIndex !== -1) this.#buffer = chunk.slice(partialTailIndex);
                    break;
                }

                if (boundaryIndex > index) yield this.#chunkEvent(chunk.subarray(index, boundaryIndex));
                yield { type: 'end', size: this.#partSize };

                index = boundaryIndex + this.#boundaryLength;
                this.#state = StateAfterBoundary;
            }

            if (this.#state === StateAfterBoundary) {
                if (chunkLength - index < 2) {
                    this.#buffer = chunk.slice(index);
                    break;
                }

                if (chunk[index] === 45 && chunk[index + 1] === 45) {
                    this.#state = StateDone;
                    break;
                }

                index += 2; // Skip \r\n after the boundary
                this.#state = StateHeader;
            }

            if (this.#state === StateHeader) {
                if (chunkLength - index < 4) {
                    this.#buffer = chunk.slice(index);
                    break;
                }

                const headerEndIndex = findDoubleNewline(chunk, index);

                if ((headerEndIndex === -1 ? chunkLength : headerEndIndex) - index > MAX_HEADER_SIZE) {
                    throw new MultipartParseError('Part header exceeds maximum size');
                }
                if (headerEndIndex === -1) {
                    this.#buffer = chunk.slice(index);
                    break;
                }

                yield parsePartHeader(chunk.subarray(index, headerEndIndex));
                this.#partSize = 0;

                index = headerEndIndex + 4; // Skip \r\n\r\n
                this.#state = StateBody;
                continue;
            }

            if (this.#state === StateStart) {
                if (chunkLength < this.#openingBoundary.length) {
                    this.#buffer = chunk.slice();
                    break;
                }
                if (!this.#openingBoundary.every((byte, i) => chunk[i] === byte)) {
                    throw new MultipartParseError('Invalid multipart stream: missing initial boundary');
                }

                index = this.#openingBoundary.length;
                this.#state = StateAfterBoundary;
            }
        }
    }

    #chunkEvent(data: Uint8Array): MultipartEvent {
        if (this.#partSize + data.length > this.#maxFileSize) {
            throw new MaxFileSizeExceededError(this.#maxFileSize);
        }
        this.#partSize += data.length;
        return { type: 'chunk', data };
    }

    public finish(): void {
        if (this.#state !== StateDone) {
            throw new MultipartParseError('Multipart stream not finished');
        }
    }
}

function getMultipartBoundary(contentType: string): string | null {
    const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
    return match ? (match[1] ?? match[2]) : null;
}

// Per part one `part` event, its `chunk` events and one `end`. A chunk is a view into the network buffer, so it is used
// before the next event, or copied to keep it.
export async function* parseMultipartRequest(
    request: Request,
    options: { maxFileSize: number },
): AsyncGenerator<MultipartEvent, void, unknown> {
    const contentType = request.headers.get('content-type');
    if (!contentType?.startsWith('multipart/')) {
        throw new MultipartParseError('Request is not a multipart request');
    }
    const boundary = getMultipartBoundary(contentType);
    if (!boundary) {
        throw new MultipartParseError('Invalid Content-Type header: missing boundary');
    }
    if (boundary.length > MAX_BOUNDARY_LENGTH) {
        throw new MultipartParseError('Invalid Content-Type header: boundary too long');
    }
    if (!request.body) {
        throw new MultipartParseError('Request body is empty');
    }

    const parser = new MultipartParser(boundary, options.maxFileSize);
    for await (const chunk of request.body) {
        yield* parser.write(chunk);
    }
    parser.finish();
}

// The body of the part whose `part` event was just read. It steps through the events by hand, as a `for await` would
// close them, and the request with them, once this part ends.
export async function* readPartBody(events: AsyncGenerator<MultipartEvent>): AsyncGenerator<Uint8Array> {
    for (let next = await events.next(); !next.done && next.value.type === 'chunk'; next = await events.next()) {
        yield next.value.data;
    }
}
