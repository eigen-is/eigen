// Tells the homes of the people a path is shared with that its sharing changed. It resolves who the ACL names,
// records each address and team in the share registry, hands the push to the relay, and sends the share emails.
// Drive calls it after an ACL change, and the changes of one path reach those homes in the order Drive made them.

import type { DrivePath } from '@workspace/lib/types/drive';
import type { DriveACL } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { referenceKind } from '@workspace/lib/types/owner';
import { getServerSettings } from '../config/server-settings';
import { pushToHomes, trackDelivery } from '../home/home-relay';
import { composeShareEmail } from '../mailer/mail-composers';
import { sendMail } from '../mailer/mailer';
import { CALLS_MOUNT_ID } from '../mount/helpers';
import { addRegistryEntry } from '../share';
import type { User } from '../user';
import { mailAddressOf, referenceOfUser, resolveReferences } from '../user/references';

// 'registered' skips the share email for a registered user, who still hears in the app, and an address
// without an account keeps the mail as its only invite. 'all' also skips those, for an internal grant
// that carries its own invite.
export type ACLPropagationOptions = { suppressShareEmail?: 'registered' | 'all' };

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
    if (path.mountId === CALLS_MOUNT_ID) return;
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
    for (const ref of diffACLPrincipals(oldACL, newACL).added) {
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
