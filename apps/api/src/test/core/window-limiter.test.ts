import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { WindowLimiter } from '../../lib/core/window-limiter';

describe('WindowLimiter', () => {
    afterEach(() => setSystemTime());

    test('a full key takes again once its hits age out of the window', () => {
        const limiter = new WindowLimiter(60_000, 2);
        expect(limiter.take('a')).toBe(true);
        expect(limiter.take('a')).toBe(true);
        expect(limiter.take('a')).toBe(false);
        expect(limiter.take('b')).toBe(true);

        setSystemTime(new Date(Date.now() + 60_000));
        expect(limiter.take('a')).toBe(true);
    });

    test('a partial release takes the oldest hits and says how many it took', () => {
        const start = Date.now();
        const limiter = new WindowLimiter(60_000, 2);
        limiter.record('a');
        setSystemTime(new Date(start + 10_000));
        limiter.record('a');
        expect(limiter.release('a', 1)).toBe(1);

        setSystemTime(new Date(start + 60_000));
        expect(limiter.take('a')).toBe(true);
        expect(limiter.take('a')).toBe(false);
        expect(limiter.release('a', 5)).toBe(2);
        expect(limiter.take('a')).toBe(true);
    });

    // A spray of fresh keys, such as unauthenticated addresses, keeps the limiter above its sweep point.
    test('past its sweep point a spray of fresh keys walks the keys only now and then', () => {
        const limiter = new WindowLimiter(60_000, 1);
        for (let i = 0; i < 2_001; i++) limiter.record(`warm ${i}`);
        const walks = spyOn(Map.prototype, Symbol.iterator);
        try {
            for (let i = 0; i < 1_000; i++) limiter.record(`spray ${i}`);
            expect(walks.mock.calls.length).toBeLessThan(10);
        } finally {
            walks.mockRestore();
        }

        setSystemTime(new Date(Date.now() + 60_000));
        expect(limiter.take('warm 0')).toBe(true);
    });
});
