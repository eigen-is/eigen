// Sends a whole selection to a bulk route that takes at most `cap` ids per request, one turn after another, and
// gathers what failed into one answer. Mail, Drive and Contacts call it from their mutations.

import type { BulkResult } from '@workspace/lib/types/bulk';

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
