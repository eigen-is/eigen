import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import { ApiError } from '../../lib/core';
import { atHome, evictHome, getHomeInTurn, HOME_OPENS_AT_ONCE, shutdownAllHomes } from '../../lib/home/get-home';
import { Home } from '../../lib/home/home';
import { createTestUser, eventually, getTestContext } from '../setup';

// A relay open queued behind full slots while the shutdown closes the homes. shutdownAllHomes refuses every home for
// the rest of the process, so this test has a file of its own.

beforeAll(async () => {
    await getTestContext();
});

afterAll(() => {
    mock.restore();
});

describe('A relay open that waits for a slot', () => {
    test('builds no Home when the shutdown closes the homes meanwhile', async () => {
        const owners = await Promise.all(
            Array.from({ length: HOME_OPENS_AT_ONCE + 1 }, (_, i) =>
                createTestUser(`relay-shutdown-${i}-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'S'),
            ),
        );
        for (const owner of owners) await evictHome(owner.id);
        const cold = owners.slice(0, HOME_OPENS_AT_ONCE);
        const queued = owners[HOME_OPENS_AT_ONCE];

        // Holds every build of these owners' homes, so the cold ones take every slot and the queued one waits.
        const ownerIds = new Set(owners.map((owner) => owner.id));
        const { promise: released, resolve: release } = Promise.withResolvers<void>();
        const reached = new Set<string>();
        const init = Home.prototype.init;
        spyOn(Home.prototype, 'init').mockImplementation(async function (this: Home) {
            if (ownerIds.has(this.user.id)) {
                reached.add(this.user.id);
                await released;
            }
            return init.call(this);
        });

        const building = Promise.allSettled(cold.map((owner) => getHomeInTurn(owner.id)));
        let shutdown: Promise<void>;
        let ended: Promise<number | undefined>;
        try {
            await eventually(async () => reached.size === HOME_OPENS_AT_ONCE || undefined, 'every slot taken');
            ended = getHomeInTurn(queued.id).then(
                () => undefined,
                (err) => (err instanceof ApiError ? err.status : undefined),
            );
            shutdown = shutdownAllHomes();
        } finally {
            release();
        }
        const status = await ended;
        await building;
        await shutdown;

        expect({ status, built: reached.has(queued.id) }).toEqual({ status: 503, built: false });
        // The homes still being built when the shutdown began are closed too.
        expect(cold.filter((owner) => atHome(owner.id))).toEqual([]);
    });
});
