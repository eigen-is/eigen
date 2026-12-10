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
