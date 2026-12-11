// A selection over the cap goes to its bulk route in turns. A turn that fails as a whole fails its own ids with its
// reason, and the turns after it still go, so what failed earlier is kept. Only when every turn fails does the
// first error come back as it is. A patch written into the cache keeps the query's age and its due reload, and a
// patch sent before its write cancels only the fetches of the queries it changes.
import { describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { MAX_BULK_IDS } from '../../constants/bulk';
import { cancelAndPatch, inTurns, patchCached } from '../../core/bulk';
import type { BulkResult } from '../../types/bulk';

const ids = Array.from({ length: MAX_BULK_IDS * 2 + 1 }, (_, i) => `id-${i}`);

describe('inTurns', () => {
    test('a turn that throws fails its ids with its reason, and the next turns still go', async () => {
        const sent: number[] = [];
        const result = await inTurns(ids, async (turn): Promise<BulkResult> => {
            sent.push(turn.length);
            if (sent.length === 2) throw new Error('Connection lost');
            return { failed: [{ id: turn[0], message: 'No access' }] };
        });
        expect(sent).toEqual([MAX_BULK_IDS, MAX_BULK_IDS, 1]);
        expect(result.failed).toHaveLength(MAX_BULK_IDS + 2);
        expect(result.failed[0]).toEqual({ id: 'id-0', message: 'No access' });
        expect(result.failed[1]).toEqual({ id: `id-${MAX_BULK_IDS}`, message: 'Connection lost' });
        expect(result.failed.at(-1)).toEqual({ id: `id-${MAX_BULK_IDS * 2}`, message: 'No access' });
    });

    test('when every turn throws, the first error comes back', async () => {
        const first = new Error('Server error');
        let calls = 0;
        const sending = inTurns(ids, async () => {
            calls++;
            throw calls === 1 ? first : new Error('Later');
        });
        await expect(sending).rejects.toBe(first);
        expect(calls).toBe(3);
    });
});

describe('patchCached', () => {
    const KEY = ['things', 'owner-1'];

    test('a patch keeps the age of the data it changes', () => {
        const queryClient = new QueryClient();
        queryClient.setQueryData(KEY, [1, 2], { updatedAt: 1000 });

        patchCached<number[]>(queryClient, { queryKey: KEY }, (data) => [...data, 3]);

        expect(queryClient.getQueryData(KEY)).toEqual([1, 2, 3]);
        expect(queryClient.getQueryState(KEY)?.dataUpdatedAt).toBe(1000);
    });

    test('a query marked stale stays stale, and no fetch starts', async () => {
        const queryClient = new QueryClient();
        queryClient.setQueryData(KEY, [1, 2]);
        await queryClient.invalidateQueries({ queryKey: KEY });

        patchCached<number[]>(queryClient, { queryKey: KEY }, (data) => [...data, 3]);

        expect(queryClient.getQueryState(KEY)?.isInvalidated).toBe(true);
        expect(queryClient.isFetching({ queryKey: KEY })).toBe(0);
    });

    test('a patch that answers undefined sets nothing', () => {
        const queryClient = new QueryClient();
        const data = [1, 2];
        queryClient.setQueryData(KEY, data, { updatedAt: 1000 });

        patchCached<number[]>(queryClient, { queryKey: KEY }, () => undefined);

        expect(queryClient.getQueryData(KEY)).toBe(data);
        expect(queryClient.getQueryState(KEY)?.dataUpdateCount).toBe(1);
    });
});

describe('cancelAndPatch', () => {
    test('only the fetch of a query the patch changes is cancelled, and the other one lands', async () => {
        const queryClient = new QueryClient();
        const [changed, other] = [
            ['things', 'a'],
            ['things', 'b'],
        ];
        queryClient.setQueryData(changed, [1]);
        queryClient.setQueryData(other, [2]);
        const answer = Promise.withResolvers<number[]>();
        const fetches = [changed, other].map((queryKey) =>
            queryClient.fetchQuery({ queryKey, queryFn: () => answer.promise }).catch(() => undefined),
        );

        await cancelAndPatch<number[]>(queryClient, { queryKey: ['things'] }, (data) =>
            data.includes(1) ? [...data, 3] : undefined,
        );
        answer.resolve([2, 4]);

        await Promise.all(fetches);
        expect([queryClient.getQueryData(changed), queryClient.getQueryData(other)]).toEqual([
            [1, 3],
            [2, 4],
        ]);
    });
});
