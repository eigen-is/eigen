import { beforeAll, describe, expect, test } from 'bun:test';
import { createSSEStream } from '../../lib/home';
import { beginShutdown, getHome } from '../../lib/home/get-home';
import { createTestUser, getTestContext } from '../setup';

// What a home built after a graceful shutdown has ended its holders still takes. The state is one-way for the
// process, so this test has a file of its own.

describe('once the shutdown has ended the holders', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    // A new stream or collab socket would hold the wait for the requests until its bound.
    test('a home refuses a holder that must end, and still takes the holds of running work', async () => {
        beginShutdown();
        // Built after the holders ended, as a delivery or a running request builds one.
        const user = await createTestUser(`shutdown-refuse-${crypto.randomUUID()}@test.eigen.is`, 'pw-12345678', 'S');
        const home = await getHome(user.id);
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
