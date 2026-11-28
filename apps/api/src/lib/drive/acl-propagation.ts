// Tells the homes of the people a path is shared with that its sharing changed. It resolves who the
// ACL names, hands the push to the relay, and sends the share emails. Drive calls it after an ACL
// change, and the changes of one path reach those homes in the order Drive made them.

import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveACL, EffectiveMember } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import { isMemberDomainAddress } from '../config/server-config';
import { getServerSettings } from '../config/server-settings';
import { pushToHomes, trackDelivery } from '../home/home-relay';
import { composeShareEmail } from '../mailer/mail-composers';
import { sendMail } from '../mailer/mailer';
import { addRegistryEntry } from '../share';
import { referenceOfUser, resolveReference } from '../user/references';

// 'registered' skips the share email for a registered user, who still hears in the app, and an address
// without an account keeps the mail as its only invite. 'all' also skips those, for an internal grant
// that carries its own invite.
export type ACLPropagationOptions = { suppressShareEmail?: 'registered' | 'all' };

// The accounts the entries name now. An address or a team also gets a registry row, so a guest who signs in later,
// or again after the cleanup, and whoever joins the team later, find the share.
export async function resolveACLUserIds(ownerId: string, acls: DriveACL[]): Promise<Set<string>> {
    const ids = new Set<string>();
    // The old and the new list mostly name the same people.
    for (const ref of new Set(acls.map((acl) => acl.id))) {
        const kind = parseReference(ref)?.kind;
        if (kind === 'email' || kind === 'team') await addRegistryEntry(ownerId, ref);
        for (const user of await resolveReference(ref)) ids.add(user.id);
    }
    return ids;
}

export function diffACLPrincipals(
    oldACL: DriveACL[] | null,
    newACL: DriveACL[] | null,
): { added: Reference[]; removed: Reference[] } {
    const oldIds = new Set((oldACL ?? []).map((entry) => entry.id));
    const newIds = new Set((newACL ?? []).map((entry) => entry.id));
    return {
        added: [...newIds].filter((id) => !oldIds.has(id)),
        removed: [...oldIds].filter((id) => !newIds.has(id)),
    };
}

// The map is keyed by reference, and the most permissive entry wins.
export function addEffectiveMember(
    members: Map<Reference, EffectiveMember>,
    person: Omit<EffectiveMember, 'read' | 'write'>,
    read: boolean,
    write: boolean,
): void {
    const existing = members.get(person.ref);
    if (existing) {
        existing.read = existing.read || read;
        existing.write = existing.write || write;
    } else {
        members.set(person.ref, { ...person, read, write });
    }
}

// Everyone the entries let in now: a team as its members, a member by id with today's address. An outside address
// counts before it has an account, as its guest can sign in, and an own-domain address is nobody.
export async function resolveACLToMembers(acls: DriveACL[]): Promise<Map<Reference, EffectiveMember>> {
    const members = new Map<Reference, EffectiveMember>();
    for (const acl of acls) {
        if (parseReference(acl.id)?.kind === 'email') {
            if (!isMemberDomainAddress(acl.id)) {
                addEffectiveMember(members, { ref: acl.id, email: acl.id }, acl.read, acl.write);
            }
            continue;
        }
        for (const user of await resolveReference(acl.id)) {
            addEffectiveMember(members, { ref: referenceOfUser(user), email: user.email }, acl.read, acl.write);
        }
    }
    return members;
}

// The last fan-out of each path that has not finished. The next one of that path waits for it: an add and a revoke
// delivered out of order would bring a removed share back.
const lastFanOut = new Map<string, Promise<void>>();

export async function propagateSharedPathChange(
    path: DrivePath,
    oldACL: DriveACL[] | null,
    newACL: DriveACL[] | null,
    actor: { name: string; email: string } | null,
    options?: ACLPropagationOptions,
): Promise<void> {
    // Awaited, because its registry writes are the durable record for targets without an account.
    const ids = await resolveACLUserIds(path.ownerId, [...(oldACL ?? []), ...(newACL ?? [])]);

    // Delivery is derived state, since the owner's side enforces access, so the request doesn't wait for it.
    const previous = lastFanOut.get(path.id) ?? Promise.resolve();
    const fanOut = trackDelivery(
        previous.then(() =>
            pushToHomes(ids, {
                type: 'drive:acl-change',
                path,
                acl: newACL,
                actorEmail: actor?.email,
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
    for (const ref of diffACLPrincipals(oldACL, newACL).added) {
        // A member is mailed at today's address and an outside address as it is. A team, a former member and an
        // own-domain address get nothing: the last would reach whoever holds the mailbox now.
        const kind = parseReference(ref)?.kind;
        if (kind === 'team' || (kind === 'email' && isMemberDomainAddress(ref))) continue;
        const [account] = await resolveReference(ref);
        const address = kind === 'email' ? ref : account?.email;
        if (!address) continue;
        // Suppression only covers users reachable in the app; an address without an account still needs the invite.
        if (suppress === 'registered' && account) continue;
        if (!(kind === 'email' ? settings.guestOnAclAdd : settings.userOnAclAdd)) continue;
        sendMail(composeShareEmail(path, address, actor)).catch((err) =>
            console.error('Failed to send share email:', err),
        );
    }
}
