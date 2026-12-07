// Drive's bulk actions, such as a move or a trash of a whole selection, run one path at a time through the code a
// single path takes, with the owner's home held and a turn of the event loop between paths. A path the act refuses
// fails alone with the reason, and the rest still goes. Drive's bulk methods and SharedDrive's checked ones loop here.

import type { BulkResult } from '@workspace/lib/types/bulk';
import { ApiError, eventLoopTurn } from '../core';
import type { Drive } from './drive';

const CHANGE_FAILED = 'The item could not be changed';

// `fromTrash` says where the act finds a path, so a 404 for a path already in the other place, or no longer there at
// all, is skipped: what was asked holds. Any other 404, such as a target folder trashed meanwhile, fails.
export function eachPath(
    drive: Drive,
    mountId: string,
    ids: readonly string[],
    fromTrash: boolean,
    change: (id: string) => Promise<unknown>,
): Promise<BulkResult> {
    return drive.withHomeHeld(async () => {
        const failed: BulkResult['failed'] = [];
        for (const id of ids) {
            try {
                await change(id);
            } catch (error) {
                if (!(error instanceof ApiError)) {
                    console.error(`drive: changing path ${id} failed`, error);
                    failed.push({ id, message: CHANGE_FAILED });
                } else if (error.status !== 404 || !(await isGone(drive, mountId, id, fromTrash))) {
                    failed.push({ id, message: error.message });
                }
            }
            await eventLoopTurn();
        }
        return { failed };
    });
}

async function isGone(drive: Drive, mountId: string, id: string, fromTrash: boolean): Promise<boolean> {
    const path = await drive.getPath(mountId, id);
    return !path || (path.trashedAt !== null) !== fromTrash;
}
