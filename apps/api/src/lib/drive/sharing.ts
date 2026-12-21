// Who a path of a drive reaches, and the sharing actions built on that, such as mailing everyone with access or
// giving someone a chat. The members of a path come from the ACLs of its breadcrumb, and on a team drive from the
// team too. Drive methods such as getEffectiveMembers and inviteToChat call these, and the routes reach those
// through SharedDrive.

import { CHAT_MEMBER_KINDS } from '@workspace/lib/types/chat';
import type { DrivePath } from '@workspace/lib/types/drive';
import type {
    DriveACL,
    DriveAccessCheckResult,
    DriveAccessRecipient,
    EffectiveMember,
    InviteResult,
} from '@workspace/lib/types/drive-access';
import { readerRefs } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { emailReference, parseReference, referenceKind } from '@workspace/lib/types/owner';
import { isMemberDomainAddress } from '../config/server-config';
import { getServerSettings } from '../config/server-settings';
import { ApiError } from '../core';
import { composeCollaboratorsEmail } from '../mailer/mail-composers';
import { sendMail } from '../mailer/mailer';
import type { Mount } from '../mount';
import { getEntriesForTarget } from '../share';
import type { User } from '../user';
import { getUserByEmail } from '../user';
import {
    acceptReference,
    mailAddressOf,
    referenceForAddress,
    referenceOfUser,
    resolveReferences,
} from '../user/references';
import { canReadByLink, grantsPublicRead, isInsideDocument, isTrashedChain } from './acl';
import type { Drive } from './drive';

// Takes the paths whose ACLs count, the breadcrumb first, so a caller that read one already reads no second.
export async function membersFromCrumbs(owner: User, crumbs: readonly DrivePath[]): Promise<EffectiveMember[]> {
    const allACL = accessFromCrumbs(owner, crumbs);
    const ownerRef = parseReference(owner.id);
    const accounts = await resolveReferences(allACL.map((acl) => acl.id));
    // A team counts as its members and a member by id. An outside address counts before it has an account, as its guest
    // can sign in, and an own-domain address is nobody.
    const members = new Map<Reference, EffectiveMember>();
    for (const acl of allACL) {
        if (referenceKind(acl.id) === 'email') {
            if (!isMemberDomainAddress(acl.id)) {
                addEffectiveMember(members, acl.id, acl.read, acl.write);
            }
            continue;
        }
        for (const user of accounts.get(acl.id) ?? []) {
            addEffectiveMember(members, referenceOfUser(user), acl.read, acl.write);
        }
    }
    if (ownerRef?.kind !== 'team') {
        addEffectiveMember(members, referenceOfUser(owner), true, true);
    }
    return [...members.values()];
}

// The references that may read the path, a team as itself rather than as its members.
export function readersFromCrumbs(owner: User, crumbs: readonly DrivePath[]): Reference[] {
    return accessFromCrumbs(owner, crumbs)
        .filter((acl) => acl.read)
        .map((acl) => acl.id);
}

// For the dialog that mails a link: who each address names, whether they can read the path already, and whether an
// admin must let them in as a guest first. The owner may share anything but a trashed path or a part of a document.
export async function checkAccessForEmails(
    owner: User,
    mount: Mount,
    pathId: string,
    emails: readonly string[],
    publicLinks: boolean,
): Promise<DriveAccessCheckResult> {
    const crumbs = await mount.getBreadcrumb(pathId);
    const path = crumbs.at(-1);
    if (!path) throw new ApiError(404, 'Path not found');

    // A team reads as itself, not as its members, and a member also through a team they are in.
    const readers = new Set([
        ...readersFromCrumbs(owner, crumbs),
        ...readerRefs(await membersFromCrumbs(owner, crumbs)),
    ]);
    // An access with an end date closes on it, so a send that promises the path grants an entry instead.
    const lasting = crumbs.map((crumb) =>
        crumb.visibilityExpiresAt ? { ...crumb, visibility: 'private' as const } : crumb,
    );
    const ancestorPublic =
        !isTrashedChain(lasting) && lasting.some((crumb) => grantsPublicRead(crumb.visibility, publicLinks));
    const readByLink = publicLinks && canReadByLink(lasting) !== null;
    const openSignup = getServerSettings().guests.openSignup;

    const recipients: DriveAccessRecipient[] = [];
    const seen = new Set<string>();
    for (const rawEmail of emails) {
        // Sending accepts some addresses that sharing refuses, such as a domain without a dot, and sharing with those
        // would only fail.
        const address = emailReference(rawEmail);
        if (!address || seen.has(address)) continue;
        seen.add(address);
        const ref = await referenceForAddress(address);
        // An address that names nobody reads only what a visitor without a login may.
        const hasReadAccess = ref === null ? readByLink : ancestorPublic || readers.has(ref);
        // Only an outside address without an account can need an admin, and only when signup is closed.
        let needsGuestAdmission = false;
        if (ref === address && !openSignup && !(await getUserByEmail(ref))) {
            needsGuestAdmission = (await getEntriesForTarget(ref)).length === 0;
        }
        recipients.push({ email: address, ref, hasReadAccess, needsGuestAdmission });
    }

    return { name: path.name, canShare: !isTrashedChain(crumbs) && !isInsideDocument(crumbs), recipients };
}

export async function emailCollaborators(
    drive: Drive,
    mountId: string,
    pathId: string,
    subject: string | null,
    message: string,
    sendCopyToSelf: boolean,
    sender: User,
): Promise<{ failedRecipients: string[] }> {
    const path = await drive.getPath(mountId, pathId);
    if (!path) throw new ApiError(404, 'Path not found');

    const members = await drive.getEffectiveMembers(mountId, pathId);
    const self = referenceOfUser(sender);
    const recipients = members.filter((m) => sendCopyToSelf || m.ref !== self);

    const accounts = await resolveReferences(recipients.map((m) => m.ref));
    const addresses = recipients.flatMap(({ ref }) => mailAddressOf(ref, accounts.get(ref) ?? []) ?? []);
    const sent = await Promise.all(
        addresses.map((address) => sendMail(composeCollaboratorsEmail(path, subject, message, sender, address))),
    );
    const failedRecipients = addresses.filter((_, index) => !sent[index]);
    // Nobody got it, so the form has to keep the message for another try.
    if (addresses.length && failedRecipients.length === addresses.length) {
        throw new ApiError(500, `Delivery to ${failedRecipients.join(', ')} failed`);
    }
    return { failedRecipients };
}

// A chat inside a document is shared by sharing the document, whose ACL counts. A checked target is shared as it is,
// so a move in between can't share a document nobody checked.
export async function inviteToChat(
    drive: Drive,
    mountId: string,
    chatId: string,
    member: string,
    actor: User | null,
    checkedTarget?: DrivePath,
): Promise<InviteResult> {
    const id = await acceptReference(member, CHAT_MEMBER_KINDS);

    let targetPath = checkedTarget;
    if (!targetPath) {
        const chatPath = await drive.getPath(mountId, chatId);
        if (!chatPath) throw new ApiError(404, 'Chat not found');
        const container = chatPath.parentId ? await drive.findContainerPath(mountId, chatPath.parentId) : null;
        targetPath = container ?? chatPath;
    }

    if (targetPath.acl?.some((entry) => entry.id === id)) {
        return { alreadyHasAccess: true, targetPathId: targetPath.id };
    }

    await drive.updateACLDelta(mountId, targetPath.id, { add: [{ id, read: true, write: true }] }, actor);
    return { alreadyHasAccess: false, targetPathId: targetPath.id };
}

// A path in the trash is its owner's alone, so the ACLs of its chain let nobody else in until the restore. Every
// member of a team has full access to the team's drive, so the team goes in as one more entry.
function accessFromCrumbs(owner: User, crumbs: readonly DrivePath[]): DriveACL[] {
    const allACL = isTrashedChain(crumbs) ? [] : crumbs.flatMap((crumb) => crumb.acl ?? []);
    const ownerRef = parseReference(owner.id);
    if (ownerRef?.kind === 'team') allACL.push({ id: ownerRef.ref, read: true, write: true });
    return allACL;
}

// The most permissive entry wins.
function addEffectiveMember(
    members: Map<Reference, EffectiveMember>,
    ref: Reference,
    read: boolean,
    write: boolean,
): void {
    const existing = members.get(ref);
    if (existing) {
        existing.read ||= read;
        existing.write ||= write;
    } else {
        members.set(ref, { ref, read, write });
    }
}
