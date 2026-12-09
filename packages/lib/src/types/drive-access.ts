// Who may read or write a Drive path: the ACL entries a path carries and its public visibility, the delta a client
// sends to change them, and what the sharing routes answer, such as the share dialog's access list. An entry names its
// person by a reference. The rules for access held by name and for whether a caller is a stored reference live here
// too, so the API's checks and the browser's Move and Share answer them alike.

import type { DrivePath } from './drive';
import type { Reference } from './owner';
import { parseOwnerId, referenceKind, teamOwnerId } from './owner';

export type DriveACL = {
    id: Reference;
    read: boolean;
    write: boolean;
};

// Who asks: a member is only their id and a guest only their address, and the teams they are in.
export type Caller = { id: string; email: string; isGuest: boolean; teamIds: readonly string[] };

// Access held by name: the caller or a team they are in owns the path, or an ACL entry on the path or a folder above
// it names them. A path in the trash is its owners' alone until it is restored. The chain ends with the path itself.
export function holdsByName(chain: readonly DrivePath[], caller: Caller, permission: 'read' | 'write'): boolean {
    const owns = chain.some((path) => {
        const owner = parseOwnerId(path.ownerId);
        return path.ownerId === caller.id || (owner.type === 'team' && caller.teamIds.includes(owner.id));
    });
    if (owns) return true;
    if (chain.some((path) => path.trashedAt)) return false;
    return chain.some((path) => aclGrants(path.acl, caller, permission));
}

export function aclGrants(acl: readonly DriveACL[] | null, caller: Caller, permission: 'read' | 'write'): boolean {
    return (acl ?? []).some((entry) => entry[permission] && isReference(entry.id, caller));
}

// Whether the caller is the reference or in it. A member is only their id and a guest only their address, so a
// member's own address and a guest's account id match nothing.
export function isReference(ref: Reference, caller: Caller): boolean {
    switch (referenceKind(ref)) {
        case 'person':
            return !caller.isGuest && ref === caller.id;
        case 'team':
            return caller.teamIds.some((teamId) => teamOwnerId(teamId) === ref);
        case 'email':
            return caller.isGuest && ref === caller.email;
        default:
            return false;
    }
}

// What a client sends the ACL route: only what changed, which the server merges into the current ACL. The route takes
// no full list, because replacing the whole list would drop the entries another sharer added at the same time. An
// added id is a reference or a typed address, and a removed one is the reference stored on the path.
export type DriveACLDelta = {
    add?: { id: string; read: boolean; write: boolean }[];
    remove?: string[];
};

// 'link' opens the path to anyone with its URL, signed in or not; a signed-in user reads it as 'public-read'.
export type DriveVisibility = 'private' | 'public-read' | 'public-write' | 'link';

export type InviteResult = {
    alreadyHasAccess: boolean;
    targetPathId: string;
};

export type EffectiveMember = { ref: Reference; read: boolean; write: boolean };

// A share can grant write without read, and only a reader is in a chat or hears of a path.
export function readerRefs(members: readonly EffectiveMember[]): Reference[] {
    return members.filter((member) => member.read).map((member) => member.ref);
}

// What the caller may do with one path.
export type DrivePathPermissions = { canRead: boolean; canWrite: boolean };

// One row of the share dialog's access list. A direct entry is the path's own ACL plus the owner row the dialog
// synthesizes; an inherited one comes from an ancestor folder and names it. A typed address the dialog adds before a
// save is an address reference, which the server turns into a member's when one holds it.
export type DirectAccessItem = DriveACL & { owner: boolean };
export type InheritedAccessItem = DriveACL & { sourceFolderName: string };
export type DriveAccessItem =
    | (DirectAccessItem & { inherited?: never; sourceFolderName?: never })
    | (InheritedAccessItem & { owner?: never; inherited: true });

// A mail recipient as the border reads it: `ref` is null for an address on this server's domain that no member holds.
export type DriveAccessRecipient = {
    email: string;
    ref: Reference | null;
    hasReadAccess: boolean;
    needsGuestAdmission: boolean;
};
export type DriveAccessCheckResult = { canShare: boolean; recipients: DriveAccessRecipient[] };
