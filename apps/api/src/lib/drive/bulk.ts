// Drive's bulk actions, such as a move or a trash of a whole selection, run one path at a time through the code a
// single path takes, with the owner's home held and a turn of the event loop between paths. A path the act refuses
// fails alone with the reason, and the rest still goes. Drive's bulk methods and SharedDrive's checked ones loop here.

import type { BulkResult } from '@workspace/lib/types/bulk';
import { ApiError, eventLoopTurn } from '../core';
import type { Drive } from './drive';

const CHANGE_FAILED = 'The item could not be changed';

// A 404 for a path that is no longer where the act finds it is skipped, as what was asked holds. A copy never skips,
// so each id answers a copy or a failure and the client can pair them.
type Skip = 'not live' | 'not in trash' | 'never';

export function eachPath(
    drive: Drive,
    mountId: string,
    ids: readonly string[],
    skip: Skip,
    change: (id: string) => Promise<unknown>,
): Promise<BulkResult> {
    return drive.withHomeHeld(async () => {
        const failed: BulkResult['failed'] = [];
        for (const id of ids) {
            try {
                await change(id);
            } catch (error) {
                const message = await failure(drive, mountId, id, skip, error);
                if (message !== null) failed.push({ id, message });
            }
            await eventLoopTurn();
        }
        return { failed };
    });
}

// The reason a path failed, or null when it is skipped. A 404 for a path still where the act finds it, such as one
// whose target folder was trashed meanwhile, fails, and so does a path whose lookup throws too.
async function failure(drive: Drive, mountId: string, id: string, skip: Skip, error: unknown): Promise<string | null> {
    try {
        if (!(error instanceof ApiError)) throw error;
        if (error.status !== 404 || skip === 'never') return error.message;
        const path = await drive.getPath(mountId, id);
        const gone = !path || (path.trashedAt !== null) === (skip === 'not live');
        return gone ? null : error.message;
    } catch (unexpected) {
        console.error(`drive: changing path ${id} failed`, unexpected);
        return CHANGE_FAILED;
    }
}
