// Helpers a domain's change of a whole selection can share on the client: inTurns sends it to a bulk route that
// takes at most `cap` ids per request, one turn after another, and gathers what failed into one answer, which
// reportFailed counts in one toast. cancelLoaded clears the way for the patch a change writes into the cache first,
// and debounceBulkRefetch builds the refetch that the change's answer and the stream's events share.

import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';
import type { BulkResult } from '@workspace/lib/types/bulk';
import { onMutationError } from './api-error';
import { debouncePerOwner } from './debounce-per-owner';

export async function inTurns(
    ids: readonly string[],
    cap: number,
    send: (turn: string[]) => Promise<BulkResult>,
): Promise<BulkResult> {
    const failed: BulkResult['failed'] = [];
    for (let i = 0; i < ids.length; i += cap) {
        failed.push(...(await send(ids.slice(i, i + cap))).failed);
    }
    return { failed };
}

// A mutation's onSuccess, such as reportFailed({ one: 'The message', many: 'messages' }, 'moved'), which says "The
// message couldn't be moved" for one id and "3 of 200 messages couldn't be moved" for a selection.
export function reportFailed(noun: { one: string; many: string }, done: string) {
    return ({ failed }: BulkResult, { ids }: { ids: readonly string[] }): void => {
        if (failed.length === 0) return;
        const what = ids.length === 1 ? noun.one : `${failed.length} of ${ids.length} ${noun.many}`;
        onMutationError(new Error(`${what} couldn't be ${done}`));
    };
}

// An answer that lands after a patch would undo it, so the fetches with data are cancelled first. A query on its
// first load keeps loading, since a cancelled first load never restarts.
export async function cancelLoaded(queryClient: QueryClient, queryKeys: readonly QueryKey[]): Promise<void> {
    const predicate = (query: Query) => query.state.data !== undefined;
    await Promise.all(queryKeys.map((queryKey) => queryClient.cancelQueries({ queryKey, predicate })));
}

// A burst of changes refetches once, 250 ms after its last one and at least every 5 s: every loaded page of a list
// refetches, so a phone syncing for minutes would otherwise ask for hundreds a minute. A change still running under
// the owner's mutation key holds it, since its own answer comes next. A list's fetch in flight may have read before the
// change: a shown list's is cancelled, but a first load is waited for, or a steady stream would never let it end.
export function debounceBulkRefetch(
    mutationKey: (ownerId: string) => QueryKey,
    lists: (ownerId: string) => QueryKey,
    invalidate: (queryClient: QueryClient, ownerId: string) => void,
): (queryClient: QueryClient, ownerId: string) => void {
    return debouncePerOwner(
        (queryClient, ownerId) => {
            if (queryClient.isMutating({ mutationKey: mutationKey(ownerId) }) > 0) return;
            const firstLoads = queryClient
                .getQueryCache()
                .findAll({ queryKey: lists(ownerId), predicate: (query) => query.state.data === undefined })
                .map((query) => query.promise?.catch(() => undefined));
            void Promise.all([cancelLoaded(queryClient, [lists(ownerId)]), ...firstLoads]).then(() =>
                invalidate(queryClient, ownerId),
            );
        },
        250,
        5000,
    );
}
