import { beforeAll, describe, expect, test } from 'bun:test';
import { atHome, getHome, shutdownAllHomes } from '../../lib/home/get-home';
import { createSSEStream } from '../../lib/home/sse-stream';
import { statusOf } from '../rejection-test-helpers';
import { createTestUser, getTestContext } from '../setup';

// shutdownAllHomes refuses every home for the rest of the process, so its test has a file of its own.

describe('shutdownAllHomes', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    // The process ends once the shutdown is done, so a Home built during it would be killed half-open.
    test('no Home opens while shutdownAllHomes runs, and an open stream ends with its Home', async () => {
        const userId = (await createTestUser(`shutdown-gate-${crypto.randomUUID()}@test.eigen.is`, 'pw-12345678', 'S'))
            .id;
        const home = await getHome(userId);
        const reader = createSSEStream(home, 'a session no keepalive reads').getReader();
        // Holds the shutdown open until the check below is done.
        const { promise: held, resolve: release } = Promise.withResolvers<void>();
        const close = home.close.bind(home);
        home.close = async () => {
            await held;
            await close();
        };

        const shutdown = shutdownAllHomes();
        expect(await statusOf(getHome(userId))).toBe(503);
        release();
        await shutdown;
        while (!(await reader.read()).done) {}
        expect(atHome(userId)).toBe(false);
    });
});
