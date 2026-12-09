// Drive's bulk actions, such as a move or a trash of a whole selection, run one path at a time through the code a
// single path takes, with the owner's home held and a turn of the event loop between paths. Each id goes once, a folder
// before what is in it, and a path the act refuses fails alone while the rest still goes.

import { BULK_CHANGE_FAILED } from '@workspace/lib/constants/bulk';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DrivePath } from '@workspace/lib/types/drive';
import { ApiError, eventLoopTurn, inChunks } from '../core';
import type { Drive } from './drive';

const ORDER_CHUNK = 250;

// Which paths a 404 skips as gone, as what was asked still holds: those no longer live, or no longer in the trash. A
// copy skips none, so a source trashed meanwhile shows as a failure and each id answers a copy or a failure.
type SkipGone = 'live' | 'trashed' | false;

export function eachPath(
    drive: Drive,
    mountId: string,
    ids: readonly string[],
    skipGone: SkipGone,
    change: (id: string) => Promise<unknown>,
): Promise<BulkResult> {
    return drive.withHomeHeld(async () => {
        let order = [...new Set(ids)];
        if (skipGone) {
            // A folder goes before what is in it, so a path its folder's act took along is skipped as gone: a trash
            // takes the outer path first, a restore the newest trashed. Chunks keep thousands off the event loop.
            const chains: DrivePath[][] = [];
            for await (const chunk of inChunks(order, ORDER_CHUNK))
                chains.push(...(await drive.breadCrumbs(mountId, chunk)));
            const keyed = chains.map((chain, i) => ({
                id: order[i],
                key: skipGone === 'live' ? chain.length : -(chain.at(-1)?.trashedAt?.getTime() ?? 0),
            }));
            order = keyed.sort((a, b) => a.key - b.key).map(({ id }) => id);
        }
        const failed: BulkResult['failed'] = [];
        for (const id of order) {
            try {
                await change(id);
            } catch (error) {
                if (!(error instanceof ApiError)) {
                    console.error(`drive: changing path ${id} failed`, error);
                    failed.push({ id, message: BULK_CHANGE_FAILED });
                } else if (error.status !== 404 || !skipGone) {
                    failed.push({ id, message: error.message });
                } else {
                    // A 404 for a path still there, such as one whose target folder was trashed meanwhile, fails.
                    const path = await drive.getPath(mountId, id);
                    const there = path !== null && (path.trashedAt === null) === (skipGone === 'live');
                    if (there) failed.push({ id, message: error.message });
                }
            }
            await eventLoopTurn();
        }
        return { failed };
    });
}
