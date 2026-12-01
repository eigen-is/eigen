// A peer's awareness state as the cursor the grid draws for it. The sheet app's presence hook hands the live peers
// through here to the workbook, which draws each row over its cell. Awareness carries whatever a peer's client
// published, so each field is read for its type here and a peer with a field of the wrong type is left out.

import type { Presence } from './types';

// A sheet's window publishes `user` as { name, color, userId } and `selection` as { sheetId, r, c }.
export type PeerPresence = { user?: unknown; selection?: unknown };

// Peers with both an identity and a cursor become rows, one per awareness client. A same-user entry is their other
// window, shown like a peer.
export function presencesFromPeers(peers: ReadonlyMap<number, PeerPresence>): Presence[] {
    const result: Presence[] = [];
    for (const [clientId, { user, selection }] of peers) {
        if (typeof user !== 'object' || user === null || typeof selection !== 'object' || selection === null) continue;
        const name = 'name' in user ? user.name : undefined;
        const color = 'color' in user ? user.color : undefined;
        const userId = 'userId' in user ? user.userId : undefined;
        const sheetId = 'sheetId' in selection ? selection.sheetId : undefined;
        const r = 'r' in selection ? selection.r : undefined;
        const c = 'c' in selection ? selection.c : undefined;
        if (typeof name !== 'string' || typeof color !== 'string' || typeof sheetId !== 'string') continue;
        if (!isIndex(r) || !isIndex(c)) continue;
        result.push({
            clientId,
            sheetId,
            username: name,
            userId: typeof userId === 'string' ? userId : undefined,
            color,
            selection: { r, c },
        });
    }
    return result;
}

function isIndex(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}
