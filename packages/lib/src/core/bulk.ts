// Helpers a domain's change of a whole selection can share on the client: inTurns sends it to a bulk route in turns
// of at most MAX_BULK_IDS ids, one after another, and gathers what failed into one answer, which
// reportFailed counts in one toast. cancelLoaded clears the way for the patch a change writes into the cache first.

import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';
import { MAX_BULK_IDS } from '@workspace/lib/constants/bulk';
import type { BulkResult } from '@workspace/lib/types/bulk';
import { onMutationError } from './api-error';

export async function inTurns(
    ids: readonly string[],
    send: (turn: string[]) => Promise<BulkResult>,
): Promise<BulkResult> {
    const failed: BulkResult['failed'] = [];
    for (let i = 0; i < ids.length; i += MAX_BULK_IDS) {
        failed.push(...(await send(ids.slice(i, i + MAX_BULK_IDS))).failed);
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
