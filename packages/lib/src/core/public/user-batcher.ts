// Who people are, asked in batches: every lookup made in the same tick goes out as one request per route, chunked to
// the server's cap. fetchPerson asks the signed-in lookup by reference, and fetchPersonForVisitor the public route,
// which anyone may and which gives no address. The people hooks call them from their queries, so TanStack Query
// caches each answer by what was asked.

import { publicApi, usersApi } from '@workspace/lib/api';
import { MAX_PUBLIC_USERS_PER_BATCH } from '@workspace/lib/constants/public';
import type { Person } from '@workspace/lib/types/public';
import { AppError } from '../api-error';

export const fetchPerson = batched<Person>(async (ids) => {
    const res = await usersApi.lookup.post({ ids });
    if (res.error) throw new AppError(res);
    return res.data;
});

export const fetchPersonForVisitor = batched<Person>(async (ids) => {
    const res = await publicApi.users.post({ ids });
    if (res.error) throw new AppError(res);
    return res.data;
});

function batched<T>(post: (ids: string[]) => Promise<Record<string, T>>): (id: string) => Promise<T | null> {
    let pending = new Map<string, PromiseWithResolvers<T | null>>();

    async function flush() {
        const batch = pending;
        pending = new Map();
        const ids = [...batch.keys()];
        try {
            const chunks: string[][] = [];
            for (let i = 0; i < ids.length; i += MAX_PUBLIC_USERS_PER_BATCH) {
                chunks.push(ids.slice(i, i + MAX_PUBLIC_USERS_PER_BATCH));
            }
            const answers: Record<string, T> = {};
            for (const answer of await Promise.all(chunks.map(post))) Object.assign(answers, answer);
            for (const [id, waiter] of batch) waiter.resolve(answers[id] ?? null);
        } catch (error) {
            for (const waiter of batch.values()) waiter.reject(error);
        }
    }

    return (id) => {
        if (pending.size === 0) queueMicrotask(flush);
        const waiter = pending.get(id) ?? Promise.withResolvers<T | null>();
        pending.set(id, waiter);
        return waiter.promise;
    };
}
