import { afterEach, beforeAll, describe, expect, jest, test } from 'bun:test';
import { createSSEStream } from '../../lib/home';
import { endHoldersOfLoadedHomes, getHome } from '../../lib/home/get-home';
import { createTestUser, getTestContext, sessionIdOf } from '../setup';

// What the homes do once a graceful shutdown has ended their holders and waits for the running requests. The state is
// one-way for the process, so every test here runs after it is set.
const USER_IDLE_MS = 5 * 60_000;

describe('once the shutdown has ended the holders', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    afterEach(() => jest.useRealTimers());

    async function newUser(name: string) {
        return createTestUser(`shutdown-${name}-${crypto.randomUUID()}@test.eigen.is`, 'pw-12345678', 'S');
    }

    // A home that closed now would skip the shutdown's upload drain, which runs with the shutdown's own close.
    test('a home held only by an event stream does not close for its long idle', async () => {
        const user = await newUser('idle');
        const home = await getHome(user.id);
        const reader = createSSEStream(home, await sessionIdOf(user.sessionToken)).getReader();
        jest.useFakeTimers();
        home.touch();
        jest.advanceTimersByTime(USER_IDLE_MS + 60_000);

        endHoldersOfLoadedHomes();
        jest.advanceTimersByTime(USER_IDLE_MS + 60_000);
        expect(home.closing).toBe(false);
        jest.useRealTimers();
        while (!(await reader.read()).done) {}
    });

    // A new stream or collab socket would hold the wait for the requests until its bound.
    test('a home refuses a holder that must end, and still takes the holds of running work', async () => {
        endHoldersOfLoadedHomes();
        // Built after the holders ended, as a delivery or a running request builds one.
        const home = await getHome((await newUser('refuse')).id);
        let refusal: unknown;
        try {
            createSSEStream(home, 'a session no keepalive reads');
        } catch (err) {
            refusal = err;
        }
        expect(refusal).toMatchObject({ status: 503 });
        const release = home.hold();
        release();
        expect(home.closing).toBe(false);
    });
});
