// Drive's bulk actions, such as a move or a trash of a whole selection, run one path at a time through the code a
// single path takes, with the owner's home held and a turn of the event loop between paths. Each id goes once, a folder
// before what is in it, and a path the act refuses fails alone while the rest still goes. Drive's bulk methods and
// SharedDrive's checked ones loop here.

import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DrivePath } from '@workspace/lib/types/drive';
import { ApiError, eventLoopTurn, inChunks } from '../core';
import type { Drive } from './drive';

const CHANGE_FAILED = 'The item could not be changed';
const ORDER_CHUNK = 250;

// Where the act finds its paths: a 404 for a path no longer there is skipped, as what was asked holds. A copy never
// skips, so a source trashed meanwhile shows as a failure and each id answers a copy or a failure.
type From = 'drive' | 'trash' | 'none';

export function eachPath(
    drive: Drive,
    mountId: string,
    ids: readonly string[],
    from: From,
    change: (id: string) => Promise<unknown>,
): Promise<BulkResult> {
    return drive.withHomeHeld(async () => {
        const failed: BulkResult['failed'] = [];
        for (const id of await inActOrder(drive, mountId, ids, from)) {
            try {
                await change(id);
            } catch (error) {
                if (!(error instanceof ApiError)) {
                    console.error(`drive: changing path ${id} failed`, error);
                    failed.push({ id, message: CHANGE_FAILED });
                } else if (error.status !== 404 || from === 'none') {
                    failed.push({ id, message: error.message });
                } else {
                    // A 404 for a path still there, such as one whose target folder was trashed meanwhile, fails.
                    const path = await drive.getPath(mountId, id);
                    const there = path !== null && (path.trashedAt === null) === (from === 'drive');
                    if (there) failed.push({ id, message: error.message });
                }
            }
            await eventLoopTurn();
        }
        return { failed };
    });
}

// Each id once, and a folder before what is in it, so a path its folder's act took along is skipped as gone: a trash
// takes the outer path first, a restore the newest trashed. Chunks keep a list of thousands off the event loop.
async function inActOrder(drive: Drive, mountId: string, ids: readonly string[], from: From): Promise<string[]> {
    const unique = [...new Set(ids)];
    const chains: DrivePath[][] = [];
    for await (const chunk of inChunks(unique, ORDER_CHUNK)) chains.push(...(await drive.breadCrumbs(mountId, chunk)));
    if (from === 'none') return unique;
    const keyed = chains.map((chain, i) => ({
        id: unique[i],
        key: from === 'drive' ? chain.length : -(chain.at(-1)?.trashedAt?.getTime() ?? 0),
    }));
    return keyed.sort((a, b) => a.key - b.key).map(({ id }) => id);
}
