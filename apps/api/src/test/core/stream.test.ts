import { describe, expect, jest, test } from 'bun:test';
import { getEventListeners } from 'node:events';
import { eventLoopTurn, readChunks, streamBody } from '../../lib/core';
import { rejectionOf } from '../rejection-test-helpers';
import { countLoopTurns } from '../wait-test-helpers';

const IDLE_MS = 30_000;

// Delivers `count` chunks of `size` bytes, then ends, or goes silent when `hangs`.
function chunkStream({ count, size = 4, hangs = false }: { count: number; size?: number; hangs?: boolean }) {
    const state = { cancelled: false };
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
            if (sent < count) controller.enqueue(new Uint8Array(size).fill(++sent));
            else if (hangs) return new Promise(() => {});
            else controller.close();
        },
        cancel() {
            state.cancelled = true;
        },
    });
    return { stream, state };
}

// Counts what is asked of it, and says when its `finally` ran.
function countedChunks(count: number) {
    const state = { asked: 0, ended: false };
    async function* chunks(): AsyncGenerator<Uint8Array> {
        try {
            while (state.asked < count) yield new Uint8Array([++state.asked]);
        } finally {
            state.ended = true;
        }
    }
    return { chunks: chunks(), state };
}

describe('readChunks', () => {
    test('a consumer slower than the idle deadline still gets every byte', async () => {
        const { stream } = chunkStream({ count: 3 });
        const received: number[] = [];
        jest.useFakeTimers();
        try {
            for await (const chunk of readChunks(stream, { idleMs: IDLE_MS })) {
                received.push(...chunk);
                jest.advanceTimersByTime(2 * IDLE_MS);
                await eventLoopTurn();
            }
        } finally {
            jest.useRealTimers();
        }
        expect(received).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);
    });

    test('a stream that stops delivering is cancelled with a 503 at the idle deadline, not before', async () => {
        const { stream, state } = chunkStream({ count: 1, hangs: true });
        const chunks = readChunks(stream, { idleMs: IDLE_MS });
        jest.useFakeTimers();
        try {
            await chunks.next();
            const silent = rejectionOf(chunks.next());
            jest.advanceTimersByTime(IDLE_MS - 1);
            await eventLoopTurn();
            expect(state.cancelled).toBe(false);
            jest.advanceTimersByTime(1);
            await eventLoopTurn();
            // Checked before the await: a read nobody cancelled would hold it forever.
            expect(state.cancelled).toBe(true);
            expect(await silent).toMatchObject({ status: 503, message: 'Storage unavailable' });
            expect(jest.getTimerCount()).toBe(0);
        } finally {
            jest.useRealTimers();
        }
    });

    test('an abort during a read is a 503, not the end of the file', async () => {
        const { stream, state } = chunkStream({ count: 1, hangs: true });
        const controller = new AbortController();
        const chunks = readChunks(stream, { signal: controller.signal });
        await chunks.next();
        const pending = rejectionOf(chunks.next());
        controller.abort();
        expect(await pending).toMatchObject({ status: 503 });
        expect(state.cancelled).toBe(true);
    });

    test('an abort while the consumer holds a chunk cancels the stream at once, and the next read is a 503', async () => {
        const { stream, state } = chunkStream({ count: 3 });
        const controller = new AbortController();
        const chunks = readChunks(stream, { signal: controller.signal });
        await chunks.next();
        controller.abort();
        expect(state.cancelled).toBe(true);
        expect(await rejectionOf(chunks.next())).toMatchObject({ status: 503 });
    });

    test('a signal aborted before the read began is a 503 and cancels the stream', async () => {
        const { stream, state } = chunkStream({ count: 3 });
        const chunks = readChunks(stream, { signal: AbortSignal.abort() });
        expect(await rejectionOf(chunks.next())).toMatchObject({ status: 503 });
        expect(state.cancelled).toBe(true);
    });

    // A mount's signal lives as long as its Home, so each listener a read left behind would stay with it.
    test('a read that ended, threw or was stopped early leaves no listener on its signal', async () => {
        const { signal } = new AbortController();
        const listeners = () => getEventListeners(signal, 'abort').length;

        for await (const _ of readChunks(chunkStream({ count: 3 }).stream, { signal })) expect(listeners()).toBe(1);
        expect(listeners()).toBe(0);

        const tooLarge = readChunks(chunkStream({ count: 3 }).stream, { signal, maxBytes: 1 });
        expect(await rejectionOf(tooLarge.next())).toMatchObject({ status: 413 });
        expect(listeners()).toBe(0);

        for await (const _ of readChunks(chunkStream({ count: 3 }).stream, { signal })) break;
        expect(listeners()).toBe(0);
    });

    test('a consumer that stops early cancels the stream', async () => {
        const { stream, state } = chunkStream({ count: 3 });
        for await (const _ of readChunks(stream)) break;
        expect(state.cancelled).toBe(true);
    });

    test('the event loop gets a turn every 2 MB', async () => {
        const { stream } = chunkStream({ count: 8, size: 1024 * 1024 });
        const turns = countLoopTurns();
        try {
            for await (const _ of readChunks(stream)) {
            }
        } finally {
            turns.stop();
        }
        expect(turns.read()).toBeGreaterThanOrEqual(3);
    });
});

describe('streamBody', () => {
    test('delivers every chunk in order and ends', async () => {
        const { chunks, state } = countedChunks(5);
        const body = streamBody(chunks, new AbortController());
        expect(await new Response(body).bytes()).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
        expect(state.ended).toBe(true);
    });

    test('asks for one chunk ahead of its reader and no more', async () => {
        const { chunks, state } = countedChunks(5);
        const reader = streamBody(chunks, new AbortController()).getReader();
        await eventLoopTurn();
        expect(state.asked).toBe(1);
        await reader.read();
        await eventLoopTurn();
        expect(state.asked).toBe(2);
    });

    test('a chunk that fails errors the body', async () => {
        const failure = new Error('read failed');
        async function* failing(): AsyncGenerator<Uint8Array> {
            yield new Uint8Array(1);
            throw failure;
        }
        const reader = streamBody(failing(), new AbortController()).getReader();
        await reader.read();
        expect(await rejectionOf(reader.read())).toBe(failure);
    });

    test.each([
        ['a cancel', 'before the first read', 0],
        ['a cancel', 'after a read', 1],
        ['an abort', 'before the first read', 0],
        ['an abort', 'after a read', 1],
    ])('%s %s ends the generator', async (how, _when, reads) => {
        const { chunks, state } = countedChunks(5);
        const controller = new AbortController();
        const reader = streamBody(chunks, controller).getReader();
        for (let i = 0; i < reads; i++) await reader.read();
        if (how === 'a cancel') await reader.cancel();
        else controller.abort();
        await eventLoopTurn();
        expect(state.ended).toBe(true);
        expect(state.asked).toBeLessThan(5);
    });

    test('a signal aborted before the body is made ends the generator and errors the body', async () => {
        const { chunks, state } = countedChunks(5);
        const reason = new Error('closing');
        const controller = new AbortController();
        controller.abort(reason);
        const reader = streamBody(chunks, controller).getReader();
        expect(await rejectionOf(reader.read())).toBe(reason);
        await eventLoopTurn();
        expect(state.ended).toBe(true);
    });

    test('an abort nobody reads through drops the chunk that waits and errors the body', async () => {
        const controller = new AbortController();
        const reader = streamBody(countedChunks(5).chunks, controller).getReader();
        await eventLoopTurn();
        const closed = rejectionOf(reader.closed);
        const reason = new Error('closing');
        controller.abort(reason);
        expect(await closed).toBe(reason);
        expect(await rejectionOf(reader.read())).toBe(reason);
    });

    // A generator's return() waits for the read it hangs in, so the body must not wait for the generator.
    test('an abort errors the body while a chunk is still on its way, and the late chunk is dropped', async () => {
        const gate = Promise.withResolvers<void>();
        let ended = false;
        async function* slow(): AsyncGenerator<Uint8Array> {
            try {
                await gate.promise;
                yield new Uint8Array(1);
            } finally {
                ended = true;
            }
        }
        const controller = new AbortController();
        const reader = streamBody(slow(), controller).getReader();
        const read = rejectionOf(reader.read());
        const reason = new Error('closing');
        controller.abort(reason);
        expect(await read).toBe(reason);
        expect(ended).toBe(false);
        gate.resolve();
        await eventLoopTurn();
        expect(ended).toBe(true);
    });

    test('a cancel during a read that hangs stops the read and ends the generator at once', async () => {
        const { stream, state } = chunkStream({ count: 1, hangs: true });
        const controller = new AbortController();
        let ended = false;
        async function* reading(): AsyncGenerator<Uint8Array> {
            try {
                yield* readChunks(stream, { idleMs: IDLE_MS, signal: controller.signal });
            } finally {
                ended = true;
            }
        }
        const reader = streamBody(reading(), controller).getReader();
        await reader.read();
        await eventLoopTurn();
        expect(ended).toBe(false);
        await reader.cancel();
        await eventLoopTurn();
        expect(state.cancelled).toBe(true);
        expect(ended).toBe(true);
    });
});
