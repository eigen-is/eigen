import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { eventLoopTurn, streamBody } from '../../lib/core';
import { isMissingObjectCause, openStorageFile, readStorageFile, STORAGE_TIMEOUT_MS } from '../../lib/storage/deadline';
import { LocalStorage } from '../../lib/storage/local-storage';
import { S3Storage } from '../../lib/storage/s3-storage';
import { FakeS3Server } from '../fake-s3-server';
import { STALL_BOUND_MS, settlesWithin } from '../fault-storage-helpers';
import { rejectionOf, statusOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { eventually } from '../wait-test-helpers';

// The real S3Storage against a fake S3 that answers 503 SlowDown, as Hetzner does under load. Bun's S3Client never
// retries a read itself.

const TEST_DIR = join(TEST_DATA_DIR, 's3-read-retry');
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

describe('S3 requests retry a throttled answer', () => {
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
        ['a DELETE', 'deletes the object', () => storage.delete('image.png'), true, () => fake.deletes.get(key)],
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
            expect(await rejectionOf(read())).toMatchObject({ status: 503, message: 'Storage unavailable' });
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
        expect(await statusOf(readStorageFile(storage.read('missing.png')))).toBe(503);
        expect(fake.gets.get(storage.getKey('missing.png'))).toBe(1);
    });

    test('a copy of a missing object is one copy, and answers 410', async () => {
        expect(await statusOf(storage.copy('missing.png', 'copy.png'))).toBe(410);
        expect(fake.copies).toHaveLength(1);
    });

    test('a refused copy is one copy', async () => {
        fake.faults.set(key, 'deny');
        expect(await statusOf(storage.copy('image.png', 'copy.png'))).toBe(503);
        expect(fake.copies).toHaveLength(1);
    });

    test('a refused GET is one GET', async () => {
        fake.faults.set(key, 'deny');
        expect(await statusOf(readStorageFile(storage.read('image.png')))).toBe(503);
        expect(fake.gets.get(key)).toBe(1);
    });

    // A second GET would hand the reader the first half again. Big enough that a chunk arrives before the cut.
    test('a GET cut off after its first bytes is one GET', async () => {
        await storage.write('big.bin', new Uint8Array(1024 * 1024).fill(7));
        const bigKey = storage.getKey('big.bin');
        fake.faults.set(bigKey, 'cut');
        let received = 0;
        const read = async () => {
            for await (const chunk of await openStorageFile(storage.read('big.bin'))) received += chunk.byteLength;
        };
        expect(await statusOf(read())).toBe(503);
        expect(received).toBeGreaterThan(0);
        expect(fake.gets.get(bigKey)).toBe(1);
    });
});

describe('openStorageFile', () => {
    test('retries a throttled GET before it hands out the file', async () => {
        fake.slowDowns.set(key, 1);
        const chunks = await openStorageFile(storage.read('image.png'));
        expect(fake.gets.get(key)).toBe(2);
        const received: Uint8Array[] = [];
        for await (const chunk of chunks) received.push(chunk);
        expect(new Uint8Array(Bun.concatArrayBuffers(received))).toEqual(BYTES);
        expect(fake.gets.get(key)).toBe(2);
    });

    test('a GET that keeps failing throws before there is a file to read', async () => {
        fake.slowDowns.set(key, 3);
        expect(await rejectionOf(openStorageFile(storage.read('image.png')))).toMatchObject({ status: 503 });
        expect(fake.gets.get(key)).toBe(3);
    });

    test('a GET cut off after its first bytes fails the read and is not sent again', async () => {
        await storage.write('big.bin', new Uint8Array(1024 * 1024).fill(7));
        const bigKey = storage.getKey('big.bin');
        fake.faults.set(bigKey, 'cut');
        const chunks = await openStorageFile(storage.read('big.bin'));
        let received = 0;
        const drained = (async () => {
            for await (const chunk of chunks) received += chunk.byteLength;
        })();
        expect(await rejectionOf(drained)).toMatchObject({ status: 503 });
        expect(received).toBeGreaterThan(0);
        expect(fake.gets.get(bigKey)).toBe(1);
    });

    test('a gone object throws as missing, and a refused one does not', async () => {
        expect(isMissingObjectCause(await rejectionOf(openStorageFile(storage.read('missing.png'))))).toBe(true);
        fake.faults.set(key, 'deny');
        expect(isMissingObjectCause(await rejectionOf(openStorageFile(storage.read('image.png'))))).toBe(false);
    });

    test('an empty object has no chunks', async () => {
        await storage.write('empty.bin', new Uint8Array());
        const chunks = await openStorageFile(storage.read('empty.bin'));
        expect(await chunks.next()).toEqual({ done: true, value: undefined });
    });

    // The generator waits for its GET, which only the abort ends before the 30 s idle deadline.
    test.each([
        ['stall', 'cancelled'],
        ['stall', 'aborted'],
        ['stall-body', 'aborted'],
    ] as const)('a body whose GET hangs in a %s lets go at once when it is %s', async (fault, how) => {
        await storage.write('big.bin', new Uint8Array(1024 * 1024).fill(7));
        fake.faults.set(storage.getKey('big.bin'), fault);
        const controller = new AbortController();
        const ended = Promise.withResolvers<void>();
        async function* chunks(): AsyncGenerator<Uint8Array> {
            try {
                yield* await openStorageFile(storage.read('big.bin'), { signal: controller.signal });
            } finally {
                ended.resolve();
            }
        }
        const reader = streamBody(chunks(), controller).getReader();
        const drained = (async () => {
            while (!(await reader.read()).done);
        })().catch(() => {});
        await eventually(() => fake.heldCount > 0, 'the GET to hang');
        if (how === 'cancelled') await reader.cancel();
        else controller.abort();
        expect(await settlesWithin([ended.promise, drained], STALL_BOUND_MS)).toBe(true);
        await eventually(() => fake.abandoned === 1, 'the GET to close');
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
