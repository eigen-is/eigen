// What the mail routes do around a mailbox: find the user's Mail in their home, check a quota first,
// or reach into Drive. Examples are handing a message that arrived from Postfix to its recipient, and
// moving an attachment between Drive and a draft or a message. The work inside one mailbox stays in Mail.

import { MAILBOX_TRASH } from '@workspace/lib/constants/mailboxes';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { DraftAttachmentUpload, Email } from '@workspace/lib/types/mail';
import { mailAttachmentName } from '@workspace/lib/types/mail';
import type { Reference } from '@workspace/lib/types/owner';
import { getMailUploadMaxSize, getUploadMaxSize } from '../config/enforcement';
import { isRoleAddress } from '../config/server-config';
import { ApiError, payloadTooLarge } from '../core/errors';
import { getSharedDrive } from '../drive';
import { downloadName } from '../drive/serve-file';
import { getHome } from '../home';
import type { User } from '../user';
import { getOrgAdmins, getUserByEmail, isGuest } from '../user';
import { referenceOfUser } from '../user/references';
import type { Mail } from './mail-domain';

export async function getMailClient(user: User): Promise<Mail> {
    const home = await getHome(user.id);
    return home.mail;
}

export async function mailboxDeliver(to: string, file: ArrayBuffer): Promise<string> {
    // Write raw bytes verbatim — decoding to a string mangles non-UTF-8 mail (Latin-1/Shift-JIS/binary).
    const buffer = Buffer.from(file);
    const user = await getUserByEmail(to);
    // Role addresses (postmaster, abuse, noreply) have no mailbox of their own; every admin gets the bytes.
    const recipients = user ? [user] : isRoleAddress(to) ? await getOrgAdmins() : [];
    if (recipients.length === 0) throw new ApiError(404, `Recipient '${to}' not found`);
    // A throw partway through makes Postfix redeliver, duplicating for earlier admins — fine at this scale.
    let uniqueId = '';
    for (const recipient of recipients) {
        uniqueId = await (await getHome(recipient.id)).mail.mailboxDeliver(buffer);
    }
    return uniqueId;
}

export async function messageGet(user: User, messageId: string): Promise<Email> {
    const mail = await getMailClient(user);
    const message = await mail.messageGet(messageId);
    if (!message) {
        throw new ApiError(404, `Message '${messageId}' not found`);
    }
    return { ...message, senderRef: await senderReference(message) };
}

// The one place an address becomes a person for display: the member who holds a message's From address, only when
// the message arrived once their account existed. The arrival is the server's stamp, so old mail from a deleted member
// never shows the next holder of the address. A forged From on our own domain still names the member.
async function senderReference(message: Email): Promise<Reference | undefined> {
    const address = message.from?.value[0]?.address;
    const member = address ? await getUserByEmail(address) : null;
    return member && !isGuest(member) && message.receivedAt >= member.createdAt ? referenceOfUser(member) : undefined;
}

export async function messageMoveToTrash(user: User, messageId: string): Promise<void> {
    const mail = await getMailClient(user);
    return await mail.messageMove(messageId, MAILBOX_TRASH);
}

export async function uploadDraftAttachment(user: User, request: Request): Promise<DraftAttachmentUpload> {
    const maxSize = await getMailUploadMaxSize(user.id);
    const mailClient = await getMailClient(user);
    return await mailClient.uploadDraftAttachment(request, maxSize);
}

export async function attachFromDrive(
    user: User,
    sourceOwnerId: string,
    sourceMountId: string,
    sourcePathId: string,
): Promise<DraftAttachmentUpload> {
    const maxSize = await getMailUploadMaxSize(user.id);
    const mailClient = await getMailClient(user);

    const drive = await getSharedDrive(sourceOwnerId, user);
    const { mount, path } = await drive.resolveFile(sourceMountId, sourcePathId);
    if (path.size > maxSize) throw payloadTooLarge();

    const sourceFile = await drive.downloadFile(sourceMountId, sourcePathId);
    if (!sourceFile) throw new ApiError(404, 'Source file missing on disk');

    const filename = await downloadName(mount, path);
    return await mailClient.stageDriveAttachment(sourceFile, filename, path.mimeType, maxSize);
}

export async function saveAttachmentsToDrive(
    user: User,
    messageId: string,
    indexes: number[],
    targetOwnerId: string,
    targetMountId: string,
    targetParentId: string,
): Promise<DrivePath[]> {
    if (indexes.length === 0) throw new ApiError(400, 'No attachments selected');
    if (new Set(indexes).size !== indexes.length) throw new ApiError(400, 'Duplicate attachment indexes');
    if (indexes.some((i) => !Number.isInteger(i) || i < 0)) throw new ApiError(400, 'Invalid attachment index');

    const mail = await getMailClient(user);
    const drive = await getSharedDrive(targetOwnerId, user);
    const maxSize = await getUploadMaxSize(targetOwnerId, targetMountId);

    // Indexes refer to positions in the raw parsed EML attachment list (including calendar parts).
    // Parse the EML once and index into the result — avoids re-parsing on every iteration.
    const attachments = await mail.messageGetAttachments(messageId);
    for (const index of indexes) {
        if (index >= attachments.length) throw new ApiError(404, `Attachment ${index} not found`);
    }

    // Validate + materialize every selected attachment BEFORE the first write, so a late invalid or
    // oversized attachment can't leave earlier files persisted (a retry would then duplicate them).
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
