import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { time, timeSync } from '../../utils/timing';
import { rejectionOf } from '../rejection-test-helpers';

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
            await Bun.sleep(120);
        });
        // Count only this test's own label: bun runs the whole suite in one process with one
        // global console.log, so background async work from other tests can log into `logs` too.
        const own = logs.filter((l) => l.startsWith('[timing] test.logs '));
        expect(own.length).toBe(1);
        expect(own[0]).toMatch(/^\[timing\] test\.logs \d+\.\d+ms$/);
    });

    test('does not log for fast operations', async () => {
        await time('test.fast', () => 42);
        expect(logs.filter((l) => l.startsWith('[timing] test.fast ')).length).toBe(0);
    });

    test('logs even if a slow function throws', async () => {
        expect(
            (
                await rejectionOf(
                    time('test.throws', async () => {
                        await Bun.sleep(120);
                        throw new Error('boom');
                    }),
                )
            ).message,
        ).toContain('boom');
        const own = logs.filter((l) => l.startsWith('[timing] test.throws '));
        expect(own.length).toBe(1);
        expect(own[0]).toMatch(/^\[timing\] test\.throws \d+\.\d+ms$/);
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
        timeSync('test.syncSlow', () => Bun.sleepSync(120));
        const own = logs.filter((l) => l.startsWith('[timing] test.syncSlow '));
        expect(own.length).toBe(1);
        expect(own[0]).toMatch(/^\[timing\] test\.syncSlow \d+\.\d+ms$/);
    });

    test('rethrows, and still logs a slow block', () => {
        expect(() =>
            timeSync('test.syncThrows', () => {
                Bun.sleepSync(120);
                throw new Error('boom');
            }),
        ).toThrow('boom');
        expect(logs.filter((l) => l.startsWith('[timing] test.syncThrows ')).length).toBe(1);
    });
});
