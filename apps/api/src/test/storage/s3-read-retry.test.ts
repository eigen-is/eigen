import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { eventLoopTurn } from '../../lib/core';
import { readStorageFile, STORAGE_TIMEOUT_MS, streamStorageFile } from '../../lib/storage/deadline';
import { LocalStorage } from '../../lib/storage/local-storage';
import { S3Storage } from '../../lib/storage/s3-storage';
import { FakeS3Server } from '../fake-s3-server';

// The real S3Storage against a fake S3 that answers 503 SlowDown, as Hetzner does under load. Bun's S3Client never
// retries a read itself.

const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-s3-read-retry-${Date.now()}`);
const BYTES = new Uint8Array(4096).fill(7);

let fake: FakeS3Server;
let storage: S3Storage;
let key: string;

beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
beforeEach(async () => {
    fake = new FakeS3Server(new LocalStorage(join(TEST_DIR, `bucket-${Math.random().toString(36).slice(2)}`)));
    storage = new S3Storage(await fake.start());
    await storage.write('image.png', BYTES);
    key = storage.getKey('image.png');
});
afterEach(async () => {
    fake.heal();
    await fake.stop();
});
afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

describe('S3 reads retry a throttled answer', () => {
    test.each([
        ['a HEAD', 'finds the object', () => storage.exists('image.png'), true, () => fake.heads.get(key)],
        ['a stat', 'reads the size', () => storage.size('image.png'), BYTES.length, () => fake.heads.get(key)],
        [
            'a GET',
            'reads the whole body',
            async () => new Uint8Array(await readStorageFile(storage.read('image.png'))),
            BYTES,
            () => fake.gets.get(key),
        ],
        [
            'a copy',
            'copies the object',
            async () => {
                await storage.copy('image.png', 'copy.png');
                return new Uint8Array(await storage.read('copy.png').arrayBuffer());
            },
            BYTES,
            () => fake.copies.length,
        ],
    ])('%s answered 503 SlowDown once %s on the next attempt', async (_request, _outcome, read, expected, requests) => {
        fake.slowDowns.set(key, 1);
        expect(await read()).toEqual(expected);
        expect(requests()).toBe(2);
    });

    test.each([
        ['HEADs', () => storage.exists('image.png'), () => fake.heads.get(key)],
        ['stats', () => storage.size('image.png'), () => fake.heads.get(key)],
        ['GETs', () => readStorageFile(storage.read('image.png')), () => fake.gets.get(key)],
        ['copies', () => storage.copy('image.png', 'copy.png'), () => fake.copies.length],
    ])(
        'three SlowDowns in a row answer 503 Storage unavailable after exactly three %s',
        async (_requests, read, requests) => {
            fake.slowDowns.set(key, 3);
            await expect(read()).rejects.toMatchObject({ status: 503, message: 'Storage unavailable' });
            expect(requests()).toBe(3);
        },
    );
});

describe('S3 reads do not retry a definite answer', () => {
    test('a missing object is one HEAD per probe', async () => {
        expect(await storage.exists('missing.png')).toBe(false);
        expect(await storage.size('missing.png')).toBeNull();
        expect(fake.heads.get(storage.getKey('missing.png'))).toBe(2);
    });

    test('a missing object is one GET', async () => {
        await expect(readStorageFile(storage.read('missing.png'))).rejects.toMatchObject({ status: 503 });
        expect(fake.gets.get(storage.getKey('missing.png'))).toBe(1);
    });

    test('a copy of a missing object is one copy, and answers 410', async () => {
        await expect(storage.copy('missing.png', 'copy.png')).rejects.toMatchObject({ status: 410 });
        expect(fake.copies).toHaveLength(1);
    });

    test('a refused copy is one copy', async () => {
        fake.faults.set(key, 'deny');
        await expect(storage.copy('image.png', 'copy.png')).rejects.toMatchObject({ status: 503 });
        expect(fake.copies).toHaveLength(1);
    });

    test('a refused GET is one GET', async () => {
        fake.faults.set(key, 'deny');
        await expect(readStorageFile(storage.read('image.png'))).rejects.toMatchObject({ status: 503 });
        expect(fake.gets.get(key)).toBe(1);
    });

    // A second GET would hand the chunk handler the first half again. Big enough that a chunk arrives before the cut.
    test('a GET cut off after its first bytes is one GET', async () => {
        await storage.write('big.bin', new Uint8Array(1024 * 1024).fill(7));
        const bigKey = storage.getKey('big.bin');
        fake.faults.set(bigKey, 'cut');
        let received = 0;
        const read = streamStorageFile(storage.read('big.bin'), (chunk) => {
            received += chunk.byteLength;
        });
        await expect(read).rejects.toMatchObject({ status: 503 });
        expect(received).toBeGreaterThan(0);
        expect(fake.gets.get(bigKey)).toBe(1);
    });
});

describe('a retry stays inside the storage deadline', () => {
    // The probe settles from the deadline's race, so the count waits for the retry loop's next turn, not the probe.
    test('a HEAD stops retrying when the deadline fires during its wait', async () => {
        fake.slowDowns.set(key, 3);
        const attempts = spyOn(storage, 'read');
        jest.useFakeTimers();
        try {
            const probe = storage.exists('image.png').catch((error: unknown) => error);
            // Short of the deadline by less than the first wait, which is at least 200 ms.
            jest.advanceTimersByTime(STORAGE_TIMEOUT_MS - 100);
            // The deadline and the wait it must stop are both armed.
            for (let turn = 0; jest.getTimerCount() < 2 && turn < 1_000_000; turn++) await eventLoopTurn();
            jest.advanceTimersByTime(100);
            expect(await probe).toMatchObject({ status: 503 });
            // The deadline's abort cleared the wait, so no later HEAD can be sent.
            expect(jest.getTimerCount()).toBe(0);
            await eventLoopTurn();
            expect(attempts).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
            attempts.mockRestore();
        }
        expect(fake.heads.get(key)).toBe(1);
    });

    // retryStorageRequest warns right before it waits, so the abort lands inside the wait. The timer count comes before
    // any await on the read: a wait the abort did not reach would hold it on the fake clock forever.
    test("a GET stops retrying when its read's signal aborts during the wait", async () => {
        fake.slowDowns.set(key, 3);
        const waiting = Promise.withResolvers<void>();
        const warn = spyOn(console, 'warn').mockImplementation(() => waiting.resolve());
        const file = storage.read('image.png');
        const attempts = spyOn(file, 'stream');
        jest.useFakeTimers();
        try {
            const controller = new AbortController();
            const read = readStorageFile(file, { signal: controller.signal }).catch((error: unknown) => error);
            await waiting.promise;
            controller.abort();
            await eventLoopTurn();
            // The abort cleared the wait, so no later GET can be sent.
            expect(jest.getTimerCount()).toBe(0);
            expect(await read).toMatchObject({ status: 503 });
            await eventLoopTurn();
            expect(attempts).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
            warn.mockRestore();
        }
        expect(fake.gets.get(key)).toBe(1);
    });
});
