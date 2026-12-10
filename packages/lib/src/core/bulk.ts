// Helpers a domain's change written into the cache first can share on the client, such as Mail's, Contacts' and
// Drive's. inTurns sends a whole selection to a bulk route in turns of at most MAX_BULK_IDS ids and gathers what
// failed into one answer, which reportFailed counts in one toast in failedMessage's words. cancelAndPatch writes a
// change into the cached queries it alters before it is sent, and patchCached writes an answer into them.

import type { Query, QueryClient, QueryFilters, QueryKey } from '@tanstack/react-query';
import { MAX_BULK_IDS } from '@workspace/lib/constants/bulk';
import type { BulkResult } from '@workspace/lib/types/bulk';
import { getErrorMessage, onMutationError } from './api-error';

type BulkNoun = { one: string; many: string };

// A turn that fails as a whole fails its own items with its reason, and the next turns still go. Only when every turn
// fails does its first error throw, as it says best what went wrong.
export async function inTurns<T extends string | { id: string }>(
    items: readonly T[],
    send: (turn: T[]) => Promise<BulkResult>,
): Promise<BulkResult> {
    const failed: BulkResult['failed'] = [];
    let answered = false;
    let firstError: unknown;
    for (let i = 0; i < items.length; i += MAX_BULK_IDS) {
        const turn = items.slice(i, i + MAX_BULK_IDS);
        try {
            failed.push(...(await send(turn)).failed);
            answered = true;
        } catch (error) {
            firstError ??= error;
            const message = getErrorMessage(error);
            for (const item of turn) failed.push({ id: typeof item === 'string' ? item : item.id, message });
        }
    }
    if (!answered && items.length > 0) throw firstError;
    return { failed };
}

// A mutation's onSuccess, such as reportFailed({ one: 'The message', many: 'messages' }, 'moved').
export function reportFailed(noun: BulkNoun, done: string) {
    return ({ failed }: BulkResult, { ids }: { ids: readonly string[] }): void => {
        if (failed.length === 0) return;
        onMutationError(new Error(failedMessage(noun, done, failed.length, ids.length, failed[0].message)));
    };
}

// "The message couldn't be moved: <reason>" for one id and "3 of 200 messages couldn't be moved: <reason>" for a
// selection, with the first failure's reason.
export function failedMessage(noun: BulkNoun, done: string, failed: number, of: number, reason: string): string {
    const what = of === 1 ? noun.one : `${failed} of ${of} ${noun.many}`;
    return `${what} couldn't be ${done}: ${reason}`;
}

// A bulk change of this tab still on its way holds a refetch: a list read before its write would bring back the rows
// it patched, and its own answer refetches next.
export function isBulkChanging(queryClient: QueryClient, mutationKey: QueryKey): boolean {
    return queryClient.isMutating({ mutationKey }) > 0;
}

// An answer that lands after a patch would undo it, so the fetches with data are cancelled first. A query on its
// first load keeps loading, since a cancelled first load never restarts.
export async function cancelLoaded(queryClient: QueryClient, queryKeys: readonly QueryKey[]): Promise<void> {
    const predicate = (query: Query) => query.state.data !== undefined;
    await Promise.all(queryKeys.map((queryKey) => queryClient.cancelQueries({ queryKey, predicate })));
}

// A fetch on its way would land over the patch, so only the queries the patch changes are cancelled, and every other
// fetch still lands. A query on its first load has nothing to change, so it keeps loading.
export async function cancelAndPatch<T>(
    queryClient: QueryClient,
    filters: QueryFilters,
    patch: (data: T, query: Query) => T | undefined,
): Promise<void> {
    const changed = queryClient
        .getQueryCache()
        .findAll(filters)
        .filter((query) => {
            const data = queryClient.getQueryData<T>(query.queryKey);
            return data !== undefined && patch(data, query) !== undefined;
        });
    await Promise.all(changed.map(({ queryKey }) => queryClient.cancelQueries({ queryKey, exact: true })));
    patchCached(queryClient, filters, patch);
}

// Every write of a patch: a query that doesn't change isn't set. TanStack takes set data as fetched, fresh and no
// longer invalidated, so a patch keeps the query's age and marks again a reload that was due.
export function patchCached<T>(
    queryClient: QueryClient,
    filters: QueryFilters,
    patch: (data: T, query: Query) => T | undefined,
): void {
    for (const query of queryClient.getQueryCache().findAll(filters)) {
        const data = queryClient.getQueryData<T>(query.queryKey);
        const next = data === undefined ? undefined : patch(data, query);
        if (next === undefined) continue;
        const { isInvalidated, dataUpdatedAt } = query.state;
        queryClient.setQueryData<T>(query.queryKey, next, { updatedAt: dataUpdatedAt });
        if (isInvalidated) {
            void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true, refetchType: 'none' });
        }
    }
}
