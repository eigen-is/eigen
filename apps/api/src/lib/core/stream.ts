// The one loop that reads a stream chunk by chunk, such as a request body or a storage read, and the event
// loop turn it gives every 2 MiB, so a large local file never holds the API while it is read. The chunks are
// pulled, so a slow consumer, such as a browser taking a download through `streamBody`, slows the read. Other
// long loops, such as a backup's walk over a drive or a bulk change of messages or contacts, take the same turn
// between steps, and `inChunks` gives a batch that turn between its chunks, such as a storage delete's.

import { ApiError, payloadTooLarge, storageUnavailable } from './errors';

const YIELD_EVERY_BYTES = 2 * 1024 * 1024;

// A 413 past maxBytes. With idleMs it is a storage read: a read silent for idleMs, an aborted signal or a failed
// read cancels it and answers 503. The time a consumer takes between two reads does not count.
export async function* readChunks(
    stream: ReadableStream<Uint8Array>,
    opts: { idleMs?: number; maxBytes?: number; signal?: AbortSignal } = {},
): AsyncGenerator<Uint8Array> {
    const { idleMs, maxBytes = Number.POSITIVE_INFINITY, signal } = opts;
    let reader: ReadableStreamDefaultReader<Uint8Array>;
    try {
        reader = stream.getReader();
    } catch (error) {
        // Bun opens a local file here, so a missing one throws its ENOENT before the first read.
        if (idleMs === undefined) throw error;
        throw storageUnavailable(error);
    }
    let stopped = false;
    const cancel = () => {
        reader.cancel().catch(() => {});
    };
    const stop = () => {
        stopped = true;
        cancel();
    };
    signal?.addEventListener('abort', stop);
    if (signal?.aborted) stop();
    let size = 0;
    let unyielded = 0;
    try {
        while (true) {
            const timer = idleMs === undefined ? undefined : setTimeout(stop, idleMs);
            const { done, value } = await reader
                .read()
                .catch((error: unknown) => {
                    if (idleMs === undefined || error instanceof ApiError) throw error;
                    console.error('Storage read failed:', error);
                    throw storageUnavailable(error);
                })
                .finally(() => clearTimeout(timer));
            // A read pending when cancel() runs resolves done rather than throwing, hence the flag.
            if (stopped) throw storageUnavailable();
            if (done) return;
            size += value.byteLength;
            if (size > maxBytes) throw payloadTooLarge();
            yield value;
            unyielded += value.byteLength;
            if (unyielded >= YIELD_EVERY_BYTES) {
                unyielded = 0;
                await eventLoopTurn();
            }
        }
    } finally {
        signal?.removeEventListener('abort', stop);
        cancel();
    }
}

// Hands every chunk of readChunks to onChunk and answers the total.
export async function consumeStream(
    stream: ReadableStream<Uint8Array>,
    onChunk: (chunk: Uint8Array) => void,
    opts: { idleMs?: number; maxBytes?: number; signal?: AbortSignal } = {},
): Promise<number> {
    let size = 0;
    for await (const chunk of readChunks(stream, opts)) {
        size += chunk.byteLength;
        onChunk(chunk);
    }
    return size;
}

// A response body, at most one chunk ahead of its reader. An abort errors it at once and ends the generator, and a
// cancel aborts. The reads behind the generator take the same controller's signal, as return() waits for one that hangs.
export function streamBody(chunks: AsyncGenerator<Uint8Array>, abort: AbortController): ReadableStream<Uint8Array> {
    const { signal } = abort;
    const push = async (controller: ReadableStreamDefaultController<Uint8Array>) => {
        const { done, value } = await chunks.next();
        if (done) controller.close();
        else controller.enqueue(value);
    };
    return new ReadableStream({
        start(controller) {
            const stop = () => {
                controller.error(signal.reason);
                chunks.return(undefined).catch(() => {});
            };
            // Asked for at once, even for a client that left already: return() on a generator that never started runs
            // no `finally`. It also fills the stream's default queue of one chunk.
            const first = push(controller);
            if (signal.aborted) stop();
            else signal.addEventListener('abort', stop, { once: true });
            return first;
        },
        pull: push,
        cancel: () => abort.abort(),
    });
}

export function eventLoopTurn(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
}

// A batch in chunks of `size`, with a turn of the event loop between them, so a change of thousands never holds it.
// With a weight, a chunk also ends before it would pass `weight.max`, though one heavy item still makes a chunk.
export async function* inChunks<T>(
    items: readonly T[],
    size: number,
    weight?: { max: number; of: (item: T) => number },
): AsyncGenerator<T[]> {
    let chunk: T[] = [];
    let total = 0;
    for (const item of items) {
        const itemWeight = weight?.of(item) ?? 0;
        if (chunk.length === size || (weight && chunk.length > 0 && total + itemWeight > weight.max)) {
            yield chunk;
            await eventLoopTurn();
            chunk = [];
            total = 0;
        }
        chunk.push(item);
        total += itemWeight;
    }
    if (chunk.length > 0) yield chunk;
}

// `run` takes each chunk in turn and answers the items it left, such as the keys a delete kept.
export async function runInChunks<T>(
    items: readonly T[],
    size: number,
    run: (chunk: readonly T[]) => Promise<T[]>,
): Promise<T[]> {
    const left: T[] = [];
    for await (const chunk of inChunks(items, size)) left.push(...(await run(chunk)));
    return left;
}
