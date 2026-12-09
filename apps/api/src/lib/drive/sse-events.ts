// Builds the drive events that tell open tabs a file or folder changed, so they refetch it. An event names the path by
// its ids and nothing more, so the path's name and ACL never travel on the stream. broadcastToOwnerAndMembers sends one
// to the owner and to the members who can read the path, such as a team's members or the people a folder above it is
// shared with, as loadedReaders finds them. Another domain's event about a path, such as a chat's, goes out through it.

import type { Reference } from '@workspace/lib/types/owner';
import type { SSEvent, SSEventDrive } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { loadedOwnerIds } from '../home/get-home';
import { broadcastToHomes } from '../home/home-relay';
import { accountsAmong } from '../user/references';

// Callers pass a whole DrivePath, so the ids are picked here rather than spread.
export function buildDriveEvent(
    type: SSEventDrive['type'],
    path: SSEventDrive['path'],
    oldParentId?: string | null,
): SSEventDrive {
    const { ownerId, mountId, id, parentId, mimeType } = path;
    return {
        type,
        path: { ownerId, mountId, id, parentId, mimeType },
        ...(oldParentId && { oldParentId }),
    };
}

// The ids of the members besides the owner whom an event about a path reaches: the accounts behind its readers, a
// team's members included, whose homes are loaded. A home that is not loaded has no tab to tell, so only those
// accounts are looked up, and a team as big as the org costs what its loaded homes cost.
export async function loadedReaders(ownerId: string, readers: readonly Reference[]): Promise<string[]> {
    const ids = await accountsAmong(readers, loadedOwnerIds());
    ids.delete(ownerId);
    return [...ids];
}

// Callers don't wait for it, so a failed broadcast never fails or slows the change it reports.
export async function broadcastFileHistoryUpdated(
    ownerId: string,
    path: SSEventDrive['path'],
    members: readonly string[] | Promise<readonly string[]>,
): Promise<void> {
    await broadcastToOwnerAndMembers(ownerId, members, buildDriveEvent(SSEventType.DRIVE_FILE_HISTORY_UPDATED, path));
}

// Tells the open tabs of the owner and of the members loadedReaders found. The owner's copy goes first, so a failed
// read costs only the members'.
export async function broadcastToOwnerAndMembers(
    ownerId: string,
    members: readonly string[] | Promise<readonly string[]>,
    event: SSEvent,
): Promise<void> {
    broadcastToHomes([ownerId], event);
    broadcastToHomes(await members, event);
}
