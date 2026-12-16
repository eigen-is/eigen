// The limits Eigen puts on a storage request, which Bun's S3Client does not: a deadline on a metadata call, on a
// body that stops delivering bytes and on a PUT, and a few retries of a read, a copy or a batch delete the provider
// shed. The storage backends and a mount's reads go through here, such as storageRequest for a HEAD, a copy inside
// the bucket or a batch delete, streamStorageFile for a body and openStorageFile for one its reader paces, and so do
// the writers that hash a body while they stream it to a temp file.

import { setTimeout as sleep } from 'node:timers/promises';
import { ApiError, storageUnavailable } from '../core/errors';
import { eventLoopTurn, readChunks } from '../core/stream';
import type { FileBytes, StorageFile } from './types';

// Eigen's own bound on an S3 metadata call and on a storage read that stops delivering bytes: Bun's
// S3Client gives up only after about 360 s of silence.
export const STORAGE_TIMEOUT_MS = 30_000;

// A PUT lost in the network would otherwise keep its place in the destination's upload limit for good. Long enough
// for a slow PUT, or a copy of a file at the upload cap.
export const UPLOAD_PUT_TIMEOUT_MS = 120_000;

// Node puts the errno on the Error as `code`; a thrown value that is not one has none.
export function errnoOf(error: unknown): string | null {
    return error instanceof Error && 'code' in error ? String(error.code) : null;
}

// A storage call wraps the backend's error in an ApiError, whose cause carries the code.
function causeCode(error: unknown): string | null {
    return errnoOf(error instanceof ApiError ? error.cause : error);
}

// Only a GET body's code tells a gone key from a gone bucket or a refused one: S3Error carries no status.
export function isMissingObjectCause(error: unknown): error is ApiError {
    if (!(error instanceof ApiError)) return false;
    const code = causeCode(error);
    return code === 'NoSuchKey' || code === 'ENOENT';
}

// A request Bun's S3Client cannot abort keeps running in the background; only the caller stops waiting, and the
// signal tells a retry, or a fetch that takes it, to stop too.
export function withStorageDeadline<T>(
    request: (deadline: AbortSignal) => Promise<T>,
    ms = STORAGE_TIMEOUT_MS,
): Promise<T> {
    const deadline = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
        Promise.try(request, deadline.signal),
        new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                deadline.abort();
                reject(storageUnavailable());
            }, ms);
        }),
    ]).finally(() => clearTimeout(timer));
}

// One wait before each retry, so a read gets one attempt more than there are waits.
const RETRY_WAITS_MS: readonly number[] = [200, 800];

// Bun's S3Client reports a HEAD's 5xx and 403 alike as UnknownError, as a HEAD has no body: both are retried.
const TRANSIENT_S3_CODES = new Set([
    'SlowDown',
    'ServiceUnavailable',
    'InternalError',
    'RequestTimeout',
    'UnknownError',
    'ConnectionRefused',
    'ConnectionClosed',
]);

// Bun's S3Client never retries a read, while a provider that sheds load answers the same request a second later. A
// wait stops at the signal, and the last failure is what the caller sees.
async function retryStorageRequest<T>(
    op: string,
    key: string,
    send: () => Promise<T>,
    signal?: AbortSignal,
): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await send();
        } catch (error) {
            const code = causeCode(error);
            const wait = RETRY_WAITS_MS[attempt - 1];
            if (code === null || !TRANSIENT_S3_CODES.has(code) || wait === undefined || signal?.aborted) {
                throw error;
            }
            console.warn(`Storage ${op} of ${key} failed with ${code} on attempt ${attempt}, retrying`);
            await sleep(wait + Math.random() * (wait / 2), undefined, { signal }).catch(() => {
                throw error;
            });
        }
    }
}

// A metadata read, a copy or a batch delete: every attempt inside one deadline, whose signal each attempt gets.
export function storageRequest<T>(
    op: string,
    key: string,
    send: (deadline: AbortSignal) => Promise<T>,
    ms = STORAGE_TIMEOUT_MS,
): Promise<T> {
    return withStorageDeadline((signal) => retryStorageRequest(op, key, () => send(signal), signal), ms);
}

// Answers once the first chunk is in, so a GET that fails before that is retried and a missing file throws here. The
// file stays open until the caller reads it out, ends the generator or aborts.
export function openStorageFile(
    file: StorageFile,
    opts: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<AsyncGenerator<Uint8Array>> {
    const open = async () => {
        const chunks = withFirstChunkRead(readChunks(file.stream(), { ...opts, idleMs: STORAGE_TIMEOUT_MS }));
        await chunks.next();
        return chunks;
    };
    return retryStorageRequest('read', file.name ?? '', open, opts.signal);
}

// The first step reads the first chunk and yields an empty one in its place. It also starts the generator, as return()
// on one that never ran would skip the `finally` and leave the file open.
async function* withFirstChunkRead(chunks: AsyncGenerator<Uint8Array>): AsyncGenerator<Uint8Array> {
    try {
        const first = await chunks.next();
        yield new Uint8Array();
        if (first.done) return;
        yield first.value;
        yield* chunks;
    } finally {
        await chunks.return(undefined);
    }
}

// Hands every chunk of openStorageFile to onChunk and answers the total.
export async function streamStorageFile(
    file: StorageFile,
    onChunk: (chunk: Uint8Array) => void,
    opts: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<number> {
    let size = 0;
    for await (const chunk of await openStorageFile(file, opts)) {
        size += chunk.byteLength;
        onChunk(chunk);
    }
    return size;
}

// file.arrayBuffer() as a storage read, for a body held whole in memory.
export async function readStorageFile(
    file: StorageFile,
    opts: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<ArrayBuffer> {
    const chunks: Uint8Array[] = [];
    await streamStorageFile(file, (chunk) => chunks.push(chunk), opts);
    return Bun.concatArrayBuffers(chunks);
}

// Hashes while it writes, so a payload is never held in memory twice. A StorageFile read carries the storage idle
// deadline; a request body is the client's to pace.
export async function writeTempWithHash(
    tempPath: string,
    data: FileBytes,
    opts: { signal?: AbortSignal } = {},
): Promise<{ size: number; hash: string }> {
    const hasher = new Bun.CryptoHasher('sha256');

    if (data instanceof Uint8Array) {
        await Bun.write(tempPath, data);
        hasher.update(data);
        return { size: data.byteLength, hash: hasher.digest('hex') };
    }

    const writer = Bun.file(tempPath).writer({ highWaterMark: 256 * 1024 });
    let size = 0;
    try {
        const source = data instanceof ReadableStream ? readChunks(data) : data;
        const chunks = Symbol.asyncIterator in source ? source : await openStorageFile(source, opts);
        for await (const chunk of chunks) {
            size += chunk.byteLength;
            hasher.update(chunk);
            writer.write(chunk);
        }
    } catch (error) {
        try {
            await writer.end();
        } catch {}
        throw error;
    }
    await writer.end();
    return { size, hash: hasher.digest('hex') };
}

// Read-only twin of writeTempWithHash, for bytes something else produced (a VACUUM INTO copy).
export async function hashFile(filePath: string): Promise<{ size: number; hash: string }> {
    await eventLoopTurn();
    const hasher = new Bun.CryptoHasher('sha256');
    let size = 0;
    for await (const chunk of readChunks(Bun.file(filePath).stream())) {
        size += chunk.byteLength;
        hasher.update(chunk);
    }
    return { size, hash: hasher.digest('hex') };
}
