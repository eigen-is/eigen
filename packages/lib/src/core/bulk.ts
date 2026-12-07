// Sends a whole selection to a bulk route that takes at most `cap` ids per request, one turn after another, and
// gathers what failed into one answer, which reportFailed then counts in one toast. Mail, Drive and Contacts call
// them from their mutations.

import type { BulkResult } from '@workspace/lib/types/bulk';
import { onMutationError } from './api-error';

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
