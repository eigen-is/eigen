import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { MAX_PUBLIC_USERS_PER_BATCH } from '@workspace/lib/constants/public';
import { fetchPublicUser } from '../../../core/public/user-batcher';

afterEach(() => mock.restore());

const userId = (i: number) => `u${String(i).padStart(31, '0')}`;

// Emulates the /p/users contract: 422 on batches over the cap, otherwise a member per requested id that has one, and
// nothing for an id that names nobody. Any other request is a 404.
function mockUsersEndpoint(accountless: string[] = []): number[] {
    const batchSizes: number[] = [];
    // Object.assign carries the real fetch's `preconnect` over, which Bun's `typeof fetch` requires.
    const impl = Object.assign(
        async (_input: URL | RequestInfo, init?: RequestInit) => {
            if (init?.method !== 'POST') return new Response('User not found', { status: 404 });
            const { ids } = JSON.parse(String(init.body)) as { ids: string[] };
            batchSizes.push(ids.length);
            if (ids.length > MAX_PUBLIC_USERS_PER_BATCH) return new Response('Validation failed', { status: 422 });
            const known = ids.filter((id) => !accountless.includes(id));
            return Response.json(
                Object.fromEntries(known.map((id) => [id, { name: `User ${id}`, avatar: `p/avatar/${id}` }])),
            );
        },
        { preconnect: fetch.preconnect },
    );
    spyOn(globalThis, 'fetch').mockImplementation(impl);
    return batchSizes;
}

test('resolves batches larger than the server cap by chunking requests', async () => {
    const batchSizes = mockUsersEndpoint();
    const ids = Array.from({ length: 250 }, (_, i) => userId(i));

    const users = await Promise.all(ids.map((id) => fetchPublicUser(id)));

    expect(batchSizes.every((size) => size <= MAX_PUBLIC_USERS_PER_BATCH)).toBe(true);
    expect(users.filter(Boolean).length).toBe(250);
    expect(users[249]?.name).toBe(`User ${userId(249)}`);
});

test('sends a single request when the batch fits the cap', async () => {
    const batchSizes = mockUsersEndpoint();
    const ids = Array.from({ length: MAX_PUBLIC_USERS_PER_BATCH }, (_, i) => userId(i));

    const users = await Promise.all(ids.map((id) => fetchPublicUser(id)));

    expect(batchSizes).toEqual([MAX_PUBLIC_USERS_PER_BATCH]);
    expect(users.filter(Boolean).length).toBe(MAX_PUBLIC_USERS_PER_BATCH);
});

test('resolves a lone lookup through the batch POST, null for an id that names nobody', async () => {
    const batchSizes = mockUsersEndpoint([userId(2)]);

    const member = await fetchPublicUser(userId(1));
    const nobody = await fetchPublicUser(userId(2));

    expect(batchSizes).toEqual([1, 1]);
    expect(member?.name).toBe(`User ${userId(1)}`);
    expect(nobody).toBeNull();
});
