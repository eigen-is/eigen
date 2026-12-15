import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { time, timeSync } from '../../utils/timing';
import { rejectionOf } from '../rejection-test-helpers';

// The clock time() reads, held still until a step moves it past the slow threshold.
let now = 0;
const clock = spyOn(Bun, 'nanoseconds').mockImplementation(() => now);
const slowStep = () => {
    now += 150_000_000;
};
afterAll(() => {
    clock.mockRestore();
});

describe('time()', () => {
    let logs: string[];
    let originalLog: typeof console.log;

    beforeEach(() => {
        logs = [];
        originalLog = console.log;
        console.log = (...args: unknown[]) => {
            logs.push(args.map(String).join(' '));
        };
    });

    afterEach(() => {
        console.log = originalLog;
    });

    test('returns the resolved value of an async function', async () => {
        const result = await time('test.async', async () => 42);
        expect(result).toBe(42);
    });

    test('returns the value of a sync function', async () => {
        const result = await time('test.sync', () => 'hello');
        expect(result).toBe('hello');
    });

    test('logs a [timing] line for slow operations', async () => {
        await time('test.logs', async () => {
            slowStep();
        });
        const own = logs.filter((l) => l.startsWith('[timing] test.logs '));
        expect(own.length).toBe(1);
        expect(own[0]).toBe('[timing] test.logs 150.0ms');
    });

    test('does not log for fast operations', async () => {
        await time('test.fast', () => {
            now += 50_000_000;
        });
        expect(logs.filter((l) => l.startsWith('[timing] test.fast ')).length).toBe(0);
    });

    test('logs even if a slow function throws', async () => {
        expect(
            (
                await rejectionOf(
                    time('test.throws', async () => {
                        slowStep();
                        throw new Error('boom');
                    }),
                )
            ).message,
        ).toContain('boom');
        const own = logs.filter((l) => l.startsWith('[timing] test.throws '));
        expect(own.length).toBe(1);
        expect(own[0]).toBe('[timing] test.throws 150.0ms');
    });

    test('accepts a sync function that returns a promise', async () => {
        const result = await time('test.promise', () => Promise.resolve('ok'));
        expect(result).toBe('ok');
    });
});

describe('timeSync()', () => {
    let logs: string[];
    let originalLog: typeof console.log;

    beforeEach(() => {
        logs = [];
        originalLog = console.log;
        console.log = (...args: unknown[]) => {
            logs.push(args.map(String).join(' '));
        };
    });

    afterEach(() => {
        console.log = originalLog;
    });

    test('returns the value', () => {
        expect(timeSync('test.syncValue', () => 7)).toBe(7);
        expect(logs.filter((l) => l.startsWith('[timing] test.syncValue ')).length).toBe(0);
    });

    test('logs a [timing] line for a slow block', () => {
        timeSync('test.syncSlow', slowStep);
        const own = logs.filter((l) => l.startsWith('[timing] test.syncSlow '));
        expect(own.length).toBe(1);
        expect(own[0]).toBe('[timing] test.syncSlow 150.0ms');
    });

    test('rethrows, and still logs a slow block', () => {
        expect(() =>
            timeSync('test.syncThrows', () => {
                slowStep();
                throw new Error('boom');
            }),
        ).toThrow('boom');
        expect(logs.filter((l) => l.startsWith('[timing] test.syncThrows ')).length).toBe(1);
    });
});
