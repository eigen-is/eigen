import { afterAll, describe, expect, jest, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eventLoopTurn } from '../../lib/core';
import {
    isMissingObjectCause,
    openStorageFile,
    STORAGE_TIMEOUT_MS,
    storageRequest,
    writeTempWithHash,
} from '../../lib/storage/deadline';
import { whileDiskFull } from '../full-disk-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { countLoopTurns } from '../wait-test-helpers';

const dir = mkdtempSync(join(TEST_DATA_DIR, 'deadline-'));
const SIZE = 8 * 1024 * 1024;
// Just written, so in the page cache: every read resolves at once, the case that never leaves the microtasks.
const source = join(dir, 'source.bin');
writeFileSync(source, Buffer.alloc(SIZE, 7));

afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
});

describe('writeTempWithHash', () => {
    test('a copy of a local file gives the event loop a turn every 2 MB', async () => {
        const turns = countLoopTurns();
        try {
            const { size } = await writeTempWithHash(join(dir, crypto.randomUUID()), Bun.file(source));
            expect(size).toBe(SIZE);
        } finally {
            turns.stop();
        }
        expect(turns.read()).toBeGreaterThanOrEqual(3);
    });

    // Bun's FileSink writes a large chunk at once and a small one in a later turn of the event loop.
    test.each([
        ['large', 64 * 1024],
        ['small', 1000],
    ])('a disk too full for a %s chunk fails the write and stops the source', async (_what, chunkSize) => {
        let read = 0;
        let stopped = false;
        async function* chunks() {
            try {
                while (read < 3) {
                    read++;
                    yield new Uint8Array(chunkSize);
                    await eventLoopTurn();
                }
            } finally {
                stopped = true;
            }
        }
        const failed = await rejectionOf(
            whileDiskFull(500, () => writeTempWithHash(join(dir, crypto.randomUUID()), chunks())),
        );
        expect(failed).toMatchObject({ code: 'EFBIG' });
        expect(read).toBe(1);
        expect(stopped).toBe(true);
    });
});

describe('openStorageFile on a local file', () => {
    test('reads every byte', async () => {
        let size = 0;
        for await (const chunk of await openStorageFile(Bun.file(source))) size += chunk.byteLength;
        expect(size).toBe(SIZE);
    });

    test('an empty file has no chunks', async () => {
        const empty = join(dir, crypto.randomUUID());
        writeFileSync(empty, '');
        const chunks = await openStorageFile(Bun.file(empty));
        expect(await chunks.next()).toEqual({ done: true, value: undefined });
    });

    test('a missing file throws as missing', async () => {
        const missing = await rejectionOf(openStorageFile(Bun.file(join(dir, 'missing.bin'))));
        expect(isMissingObjectCause(missing)).toBe(true);
    });

    test.each([
        ['ended', 'before its first read', 0],
        ['ended', 'after a read', 1],
        ['aborted', 'before its first read', 0],
        ['aborted', 'after a read', 1],
    ])('a file %s %s is closed', async (how, _when, reads) => {
        let closed = false;
        const stream = new ReadableStream({
            pull: (controller) => controller.enqueue(new Uint8Array(1)),
            cancel: () => {
                closed = true;
            },
        });
        const controller = new AbortController();
        const file = Object.assign(Bun.file(source), { stream: () => stream });
        const chunks = await openStorageFile(file, { signal: controller.signal });
        for (let i = 0; i < reads; i++) await chunks.next();
        expect(closed).toBe(false);
        if (how === 'ended') await chunks.return(undefined);
        else controller.abort();
        expect(closed).toBe(true);
    });

    test('a first chunk over the cap throws the 413', async () => {
        const failed = await rejectionOf(openStorageFile(Bun.file(source), { maxBytes: 1 }));
        expect(failed).toMatchObject({ status: 413 });
    });
});

describe('storageRequest', () => {
    // A copy gets a longer bound than a HEAD, so the deadline is the one the caller passes, not the default.
    test('a request that never answers fails 503 at the deadline its caller gave, and aborts its signal', async () => {
        const ms = STORAGE_TIMEOUT_MS / 10;
        let signal: AbortSignal | undefined;
        jest.useFakeTimers();
        try {
            let settled = false;
            const request = storageRequest(
                'copy',
                'key',
                (deadline) => {
                    signal = deadline;
                    return new Promise<never>(() => {});
                },
                ms,
            ).catch((error: unknown) => error);
            void request.then(() => {
                settled = true;
            });
            jest.advanceTimersByTime(ms - 1);
            await eventLoopTurn();
            expect(settled).toBe(false);

            jest.advanceTimersByTime(1);
            await eventLoopTurn();
            // Checked before the await: a request still waiting for the default deadline would hold it forever.
            expect(settled).toBe(true);
            expect(await request).toMatchObject({ status: 503, message: 'Storage unavailable' });
            expect(signal?.aborted).toBe(true);
        } finally {
            jest.useRealTimers();
        }
    });
});
