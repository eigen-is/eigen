// Helpers a domain's change of a whole selection can share on the client, such as Mail's, Contacts' and Drive's.
// inTurns sends it to a bulk route in turns of at most MAX_BULK_IDS ids, one after another, and gathers what failed
// into one answer, which reportFailed counts in one toast in failedMessage's words. cancelLoaded clears the way for the patch a change writes
// into the cache first, and isBulkChanging holds a refetch until the change is answered.

import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';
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
