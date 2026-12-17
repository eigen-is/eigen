// What the mail routes do around a mailbox, such as handing a message that arrived from Postfix to whoever owns its
// address, a member with their away reply or a team, and moving an attachment between Drive and a draft or a message.
// Drive is reached as the signed-in user, also when the mailbox is a team's. The work inside one mailbox stays in Mail.

import type { DrivePath } from '@workspace/lib/types/drive';
import type { DraftAttachmentUpload, Email } from '@workspace/lib/types/mail';
import { mailAttachmentName } from '@workspace/lib/types/mail';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { getMailUploadMaxSize, getUploadMaxSize } from '../config/enforcement';
import { isHostedAddress } from '../config/server-config';
import { ApiError, payloadTooLarge } from '../core/errors';
import { getSharedDrive } from '../drive';
import { downloadName } from '../drive/serve-file';
import { getHome, UserHome } from '../home';
import type { User } from '../user';
import { getOrgAdmins, getUserByEmail, isGuest } from '../user';
import { addressOwner } from '../user/address-owner';
import { referenceOfUser } from '../user/references';
import type { Mail } from './mail-domain';

export async function mailboxDeliver(to: string, file: ArrayBuffer): Promise<string> {
    // The raw bytes, because decoding to a string mangles mail that is not UTF-8.
    const buffer = Buffer.from(file);
    const owner = await addressOwner(to);
    if (owner.kind === 'team') {
        return (await getHome(teamOwnerId(owner.teamId))).mail.mailboxDeliver(buffer);
    }
    if (owner.kind === 'user') {
        // The user from the lookup, not the Home's copy, which is as old as the Home and may miss a deactivation. A
        // guest's Home has no settings of a person, and its mailbox refuses the mail.
        const home = await getHome(owner.user.id);
        const away =
            home instanceof UserHome ? { user: owner.user, reply: home.settings.get().email?.awayReply } : undefined;
        return home.mail.mailboxDeliver(buffer, undefined, away);
    }
    // Role addresses (postmaster, abuse, noreply) have no mailbox of their own; every admin with a mailbox here gets
    // the bytes, and the owner, made on the mail domain, always has one.
    const admins = owner.kind === 'role' ? (await getOrgAdmins()).filter((admin) => isHostedAddress(admin.email)) : [];
    if (admins.length === 0) throw new ApiError(404, `Recipient '${to}' not found`);
    // A throw partway through makes Postfix redeliver, duplicating for earlier admins, fine at this scale.
    let uniqueId = '';
    for (const admin of admins) {
        uniqueId = await (await getHome(admin.id)).mail.mailboxDeliver(buffer);
    }
    return uniqueId;
}

export async function messageGet(mail: Mail, messageId: string, signal: AbortSignal): Promise<Email> {
    const message = await mail.messageGet(messageId, signal);
    if (!message) {
        throw new ApiError(404, `Message '${messageId}' not found`);
    }
    // The sender is a member only for mail that arrived once their account existed, so old mail from a deleted member
    // never names the next holder of the address.
    const address = message.from?.value[0]?.address;
    const member = address ? await getUserByEmail(address) : null;
    const isMember = member && !isGuest(member) && message.receivedAt >= member.createdAt;
    return { ...message, senderRef: isMember ? referenceOfUser(member) : undefined };
}

export async function attachFromDrive(
    mail: Mail,
    user: User,
    sourceOwnerId: string,
    sourceMountId: string,
    sourcePathId: string,
): Promise<DraftAttachmentUpload> {
    const maxSize = await getMailUploadMaxSize(mail.home.user.id);
    const drive = await getSharedDrive(sourceOwnerId, user);
    const { mount, path } = await drive.resolveFile(sourceMountId, sourcePathId);
    if (path.size > maxSize) throw payloadTooLarge();

    const sourceFile = await drive.downloadFile(sourceMountId, sourcePathId);
    if (!sourceFile) throw new ApiError(404, 'Source file missing on disk');

    const filename = await downloadName(mount, path);
    return await mail.stageDriveAttachment(sourceFile, filename, path.mimeType, maxSize);
}

export async function saveAttachmentsToDrive(
    mail: Mail,
    user: User,
    messageId: string,
    indexes: readonly number[],
    targetOwnerId: string,
    targetMountId: string,
    targetParentId: string,
): Promise<DrivePath[]> {
    if (indexes.length === 0) throw new ApiError(400, 'No attachments selected');
    if (new Set(indexes).size !== indexes.length) throw new ApiError(400, 'Duplicate attachment indexes');
    if (indexes.some((i) => !Number.isInteger(i) || i < 0)) throw new ApiError(400, 'Invalid attachment index');

    const drive = await getSharedDrive(targetOwnerId, user);
    const maxSize = await getUploadMaxSize(targetOwnerId, targetMountId);

    const attachments = await mail.messageGetAttachments(messageId);
    for (const index of indexes) {
        if (index >= attachments.length) throw new ApiError(404, `Attachment ${index} not found`);
    }

    // All of them before the first write, so an oversized one can't leave earlier files a retry would duplicate.
    const prepared = indexes.map((index) => {
        const att = attachments[index];
        const filename = mailAttachmentName(att, index);
        const content = Buffer.from(att.content);
        if (content.byteLength > maxSize) throw payloadTooLarge();
        return { filename, contentType: att.contentType, content };
    });

    const results: DrivePath[] = [];
    for (const { filename, contentType, content } of prepared) {
        results.push(
            await drive.createFileFromData(targetMountId, targetParentId, filename, contentType, content, user),
        );
    }
    return results;
}
