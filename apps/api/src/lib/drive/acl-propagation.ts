// Tells the homes of the people a path is shared with that its sharing changed. It resolves who the ACL names,
// records each address and team in the share registry, hands the push to the relay, and sends the share emails.
// Drive calls it after an ACL change, and the changes of one path reach those homes in the order Drive made them.

import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveACL } from '@workspace/lib/types/drive-access';
import type { SharingChange } from '@workspace/lib/types/file-history';
import type { Reference } from '@workspace/lib/types/owner';
import { referenceKind } from '@workspace/lib/types/owner';
import { getServerSettings } from '../config/server-settings';
import { pushToHomes, trackDelivery } from '../home/home-relay';
import { composeShareEmail } from '../mailer/mail-composers';
import { sendMail } from '../mailer/mailer';
import { addRegistryEntry } from '../share';
import type { User } from '../user';
import { mailAddressOf, referenceOfUser, resolveReferences } from '../user/references';

// 'registered' skips the share email for a registered user, who still hears in the app, and an address
// without an account keeps the mail as its only invite. 'all' also skips those, for an internal grant
// that carries its own invite.
export type ACLPropagationOptions = { suppressShareEmail?: 'registered' | 'all' };

// What the item's history says about a save of its sharing, or null when it changed nothing.
export function sharingChange(before: DrivePath, after: DrivePath): SharingChange | null {
    const had = rolesIn(before.acl);
    const has = rolesIn(after.acl);
    const given = [...has].filter(([ref, role]) => had.get(ref) !== role);
    const editors = given.filter(([, role]) => role === 'editor').map(([ref]) => ref);
    const viewers = given.filter(([, role]) => role === 'viewer').map(([ref]) => ref);
    const removed = [...had.keys()].filter((ref) => !has.has(ref));
    const expiresAt = after.visibilityExpiresAt?.getTime() ?? null;
    // An access that expired reads as private and keeps its date, so clearing that date closes nothing.
    const accessChanged =
        before.visibility !== after.visibility ||
        (after.visibility !== 'private' && (before.visibilityExpiresAt?.getTime() ?? null) !== expiresAt);
    const restrictionChanged = before.sharingRestricted !== after.sharingRestricted;
    if (given.length + removed.length === 0 && !accessChanged && !restrictionChanged) return null;
    return {
        added: given.map(([ref]) => ref).filter((ref) => !had.has(ref)),
        removed,
        ...(editors.length > 0 && { editors }),
        ...(viewers.length > 0 && { viewers }),
        ...(accessChanged && { generalAccess: { visibility: after.visibility, expiresAt } }),
        ...(restrictionChanged && { editorsCanShare: !after.sharingRestricted }),
    };
}

// An entry that grants nothing is no access, so taking both rights away reads as a removal.
function rolesIn(acl: DriveACL[] | null): Map<Reference, 'editor' | 'viewer'> {
    const granting = (acl ?? []).filter((entry) => entry.read || entry.write);
    return new Map(granting.map((entry) => [entry.id, entry.write ? 'editor' : 'viewer']));
}

// The last fan-out of each path that has not finished. The next one of that path waits for it: an add and a revoke
// delivered out of order would bring a removed share back.
const lastFanOut = new Map<string, Promise<void>>();

export async function propagateSharedPathChange(
    path: DrivePath,
    oldACL: DriveACL[] | null,
    newACL: DriveACL[] | null,
    actor: User | null,
    options?: ACLPropagationOptions,
): Promise<void> {
    // Awaited, because its registry rows are the durable record for a guest who signs in later, or again after the
    // cleanup, and for whoever joins a team later. The old and the new list mostly name the same people.
    const refs = new Set([...(oldACL ?? []), ...(newACL ?? [])].map((entry) => entry.id));
    for (const ref of refs) {
        const kind = referenceKind(ref);
        if (kind === 'email' || kind === 'team') await addRegistryEntry(path.ownerId, ref);
    }
    const accounts = await resolveReferences([...refs]);
    const ids = new Set([...accounts.values()].flat().map((user) => user.id));

    // Delivery is derived state, since the owner's side enforces access, so the request doesn't wait for it.
    const previous = lastFanOut.get(path.id) ?? Promise.resolve();
    const fanOut = trackDelivery(
        previous.then(() =>
            pushToHomes(ids, {
                type: 'drive:acl-change',
                path,
                acl: newACL,
                actor: actor ? referenceOfUser(actor) : undefined,
                actorName: actor?.name,
            }),
        ),
    );
    lastFanOut.set(path.id, fanOut);
    fanOut.then(() => {
        if (lastFanOut.get(path.id) === fanOut) lastFanOut.delete(path.id);
    });

    const suppress = options?.suppressShareEmail;
    if (!actor || !newACL || suppress === 'all') return;
    const settings = getServerSettings().notifications.email;
    const before = new Set(oldACL?.map((entry) => entry.id));
    for (const { id: ref } of newACL) {
        if (before.has(ref)) continue;
        const reached = accounts.get(ref) ?? [];
        const address = mailAddressOf(ref, reached);
        if (!address) continue;
        // Suppression only covers users reachable in the app; an address without an account still needs the invite.
        if (suppress === 'registered' && reached.length > 0) continue;
        if (!(referenceKind(ref) === 'email' ? settings.guestOnAclAdd : settings.userOnAclAdd)) continue;
        sendMail(composeShareEmail(path, address, actor)).catch((err) =>
            console.error('Failed to send share email:', err),
        );
    }
}
