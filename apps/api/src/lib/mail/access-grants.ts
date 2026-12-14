// Grants read access to the referenced documents a sender opted to share when sending mail, for the send path to
// call. The recipients are addresses, so this is a border: the access check turns each into a reference, or none for
// an address that names nobody. Every ref is checked before any ACL is written, so one unshareable ref aborts the
// whole grant and none needs a rollback. Chat exclusion keys off the resolved path type, never the client-authored
// `ref.driveType`.

import { DRIVE_TYPE_CHAT } from '@workspace/lib/types/drive';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import { cleanAddress } from '@workspace/lib/validation';
import { ApiError } from '../core/errors';
import { getSharedDrive } from '../drive';
import { addRegistryEntry } from '../share';
import type { User } from '../user';

export async function grantAccessForReferences(
    user: User,
    refs: readonly AttachmentReference[],
    grantRefIds: readonly string[],
    emails: readonly string[],
): Promise<void> {
    // Copies of one id would each cost a full ACL write.
    const grantRefs = [...new Set(grantRefIds)].map((id) => {
        const ref = refs.find((candidate) => candidate.id === id);
        if (!ref) throw new ApiError(400, `Unknown attachment reference '${id}'`);
        return ref;
    });

    const self = cleanAddress(user.email);
    const grantEmails = emails.filter((email) => cleanAddress(email) !== self);

    if (grantRefs.length === 0 || grantEmails.length === 0) return;

    const preflighted = [];
    for (const ref of grantRefs) {
        const drive = await getSharedDrive(ref.ownerId, user);
        const path = await drive.getPath(ref.mountId, ref.id);
        if (!path) throw new ApiError(404, `Referenced file "${ref.name}" no longer exists`);
        if (path.type === DRIVE_TYPE_CHAT) {
            throw new ApiError(400, 'Chat references cannot be granted from mail');
        }
        const { canShare, recipients } = await drive.checkAccessForEmails(ref.mountId, ref.id, grantEmails);
        if (!canShare) throw new ApiError(403, `You can no longer share "${ref.name}"`);
        preflighted.push({ drive, ref, path, recipients });
    }

    for (const { drive, ref, path, recipients } of preflighted) {
        // mergeACLDelta replaces an entry it adds, so a plain write:false would take write from a write-only entry.
        const needingAcl = recipients.flatMap(({ ref: id, hasReadAccess }) => {
            if (!id || hasReadAccess) return [];
            return [{ id, read: true, write: path.acl?.find((entry) => entry.id === id)?.write ?? false }];
        });
        if (needingAcl.length > 0) {
            await drive.updateACLDelta(ref.mountId, ref.id, { add: needingAcl }, undefined, undefined, user, {
                suppressShareEmail: 'all',
            });
        }
        // Recipients who can already read (say via a public ancestor) get no ACL clutter, only a registry entry so a
        // closed-signup guest can be admitted. It is sourced from the path owner, never the sender.
        for (const recipient of recipients) {
            if (recipient.ref && recipient.hasReadAccess && recipient.needsGuestAdmission) {
                await addRegistryEntry(path.ownerId, recipient.ref);
            }
        }
    }
}
