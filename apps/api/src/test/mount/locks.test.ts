import { describe, expect, test } from 'bun:test';
import { FolderLocks } from '../../lib/mount/locks';

// Longer than the hand-over from one holder to the next takes, however many awaits it passes.
const MICROTASKS_AFTER_RELEASE = 60;

describe('FolderLocks', () => {
    test.each(['withPath', 'tryWithPath'] as const)(
        'a %s call at any moment around a release never overtakes the call that waits',
        async (method) => {
            for (let microtasks = 0; microtasks < MICROTASKS_AFTER_RELEASE; microtasks++) {
                const locks = new FolderLocks();
                const order: string[] = [];
                const release = Promise.withResolvers<void>();
                const held = locks.withPath('path', () => release.promise);
                const waiting = locks.withPath('path', async () => {
                    order.push('waiting');
                    await Promise.resolve();
                    order.push('waiting done');
                });
                release.resolve();
                for (let i = 0; i < microtasks; i++) await Promise.resolve();
                const late = locks[method]('path', async () => {
                    order.push('late');
                });
                await Promise.all([held, waiting, late]);

                expect({ microtasks, order: order.slice(0, 2) }).toEqual({
                    microtasks,
                    order: ['waiting', 'waiting done'],
                });
                // Nobody holds the lock now, so a try gets it.
                expect(await locks.tryWithPath('path', async () => 'free')).toBe('free');
            }
        },
    );
});
