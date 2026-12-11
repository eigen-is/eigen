// What the mail routes do around a mailbox: find the user's Mail in their home, check a quota first,
// or reach into Drive. Examples are handing a message that arrived from Postfix to whoever owns its address,
// a member, the admins or a team's calendar, and moving an attachment between Drive and a draft or a message.
// The work inside one mailbox stays in Mail.

import type { DrivePath } from '@workspace/lib/types/drive';
import type { DraftAttachmentUpload, Email, ParsedMail } from '@workspace/lib/types/mail';
import { isCalendarPart, mailAttachmentName } from '@workspace/lib/types/mail';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { getMailUploadMaxSize, getUploadMaxSize } from '../config/enforcement';
import { isSpamFilterEnabled } from '../config/env';
import { isHostedAddress } from '../config/server-config';
import { ApiError, payloadTooLarge } from '../core/errors';
import { getSharedDrive } from '../drive';
import { downloadName } from '../drive/serve-file';
import { getHome } from '../home';
import type { User } from '../user';
import { getOrgAdmins, getUserByEmail, isGuest } from '../user';
import { addressOwner } from '../user/address-owner';
import { referenceOfUser } from '../user/references';
import type { Mail } from './mail-domain';
import { actOnInvitation } from './mail-domain';
import { parseMail } from './mail-parser';

export async function getMailClient(user: User): Promise<Mail> {
    const home = await getHome(user.id);
    return home.mail;
}

export async function mailboxDeliver(to: string, file: ArrayBuffer): Promise<string> {
    // Write raw bytes verbatim — decoding to a string mangles non-UTF-8 mail (Latin-1/Shift-JIS/binary).
    const buffer = Buffer.from(file);
    // Asked in the order Postfix's lookup asks, team first, so an account beside a team's row never takes its mail.
    const owner = await addressOwner(to);
    if (owner.kind === 'team') {
        // An open address lists itself, so a guest's REPLY reaches the team event. The members hold their own copies,
        // so the team Home stores nothing and opens only for a calendar message.
        let parsed: ParsedMail | undefined;
        try {
            parsed = parseMail(buffer);
        } catch (error) {
            console.error(`mail: a message to ${to} does not parse, so the team acts on nothing`, error);
        }
        if (!parsed?.attachments.some(isCalendarPart) || (isSpamFilterEnabled() && parsed.spam)) return '';
        const home = await getHome(teamOwnerId(owner.teamId));
        if (home.hasCalendar) await actOnInvitation(home, parsed);
        else console.info(`iMIP: the team calendar is off, so the calendar message to ${to} is not applied`);
        return '';
    }
    // Role addresses (postmaster, abuse, noreply) have no mailbox of their own; every admin with a mailbox here gets
    // the bytes, and the owner, made on the mail domain, always has one.
    const admins = owner.kind === 'role' ? (await getOrgAdmins()).filter((admin) => isHostedAddress(admin.email)) : [];
    const recipients = owner.kind === 'user' ? [owner.user] : admins;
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
    // The sender is a member only for mail that arrived once their account existed, so old mail from a deleted member
    // never names the next holder of the address.
    const address = message.from?.value[0]?.address;
    const member = address ? await getUserByEmail(address) : null;
    const isMember = member && !isGuest(member) && message.receivedAt >= member.createdAt;
    return { ...message, senderRef: isMember ? referenceOfUser(member) : undefined };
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
