import { afterEach, beforeAll, describe, expect, jest, test } from 'bun:test';
import { createSSEStream } from '../../lib/home';
import { beginShutdown, getHome } from '../../lib/home/get-home';
import { createTestUser, getTestContext, sessionIdOf } from '../setup';

// What the homes do once a graceful shutdown has ended their holders and waits for the running requests. The state is
// one-way for the process, so each test that sets it has a file of its own.
const USER_IDLE_MS = 5 * 60_000;

describe('once the shutdown has ended the holders', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    afterEach(() => jest.useRealTimers());

    async function newUser(name: string) {
        return createTestUser(`shutdown-${name}-${crypto.randomUUID()}@test.eigen.is`, 'pw-12345678', 'S');
    }

    // A home that closed now would skip the shutdown's upload drain, which runs with the shutdown's own close. The idle
    // timer a request set before the shutdown began is one way, the release of the last stream another.
    test('neither an idle home nor one held only by an event stream closes once the shutdown has begun', async () => {
        const streamed = await newUser('stream');
        const streamedHome = await getHome(streamed.id);
        const reader = createSSEStream(streamedHome, await sessionIdOf(streamed.sessionToken)).getReader();
        jest.useFakeTimers();
        const idleHome = await getHome((await newUser('idle')).id);
        idleHome.touch();
        streamedHome.touch();
        jest.advanceTimersByTime(USER_IDLE_MS - 1000);

        beginShutdown();
        jest.advanceTimersByTime(USER_IDLE_MS + 60_000);
        expect(idleHome.closing).toBe(false);
        expect(streamedHome.closing).toBe(false);
        jest.useRealTimers();
        while (!(await reader.read()).done) {}
    });
});
