import { afterAll, describe, expect, jest, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eventLoopTurn } from '../../lib/core';
import { STORAGE_TIMEOUT_MS, storageRequest, writeTempWithHash } from '../../lib/storage/deadline';
import { countLoopTurns, TEST_DATA_DIR } from '../setup';

const dir = mkdtempSync(join(TEST_DATA_DIR, 'deadline-'));
const SIZE = 8 * 1024 * 1024;
// Just written, so in the page cache: every read resolves at once, the case that never leaves the microtasks.
const source = join(dir, 'source.bin');
writeFileSync(source, Buffer.alloc(SIZE, 7));

afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
});

describe('consumeStream', () => {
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
