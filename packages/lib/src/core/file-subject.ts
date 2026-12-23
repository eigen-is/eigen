// A file subject is one file as any surface shows it, such as a Drive item or a part of a mail. It stores only what
// identifies the file, and everything else is derived here: its name, size and URLs, how it previews, and where an
// import reads its bytes. The file actions, the quick look and the attachment chips are built on it.

import {
    BROWSER_IMAGE_MIMES,
    getBytesTextPreviewMode,
    getTextPreviewMode,
    isExiftoolExtension,
    TEXT_PREVIEW_MAX_BYTES,
} from '../constants/preview';
import type { DrivePath } from '../types/drive';
import { isCollabType } from '../types/drive';
import { isEmlFile, isIcsFile, isImageMime, isVCardFile } from '../types/file-kinds';
import type { FileImportSource, FileSubject, MailPartRef, PreviewMode, SubjectInfo } from '../types/file-subject';
import type { Attachment } from '../types/mail';
import { mailAttachmentName } from '../types/mail';
import {
    getDriveDownloadUrl,
    getDriveEmbedUrl,
    getDriveThumbnailUrl,
    getMailAttachmentEmbedUrl,
    getMailAttachmentUrl,
} from './api';

// `canWrite` says whether the viewer may write where the file sits, which a row such as a convert needs.
export function subjectFromPath(path: DrivePath, canWrite = true): FileSubject {
    const subject: FileSubject = { drive: path };
    if (!canWrite) subject.readOnly = true;
    return subject;
}

// `index` is the raw part index the mail routes address, calendar parts included.
export function subjectFromMailAttachment(
    ownerId: string,
    messageId: string,
    index: number,
    att: Pick<Attachment, 'contentType' | 'filename' | 'size'>,
): FileSubject {
    return { mail: { ownerId, messageId, index }, part: att, attachment: true };
}

export function subjectInfo(subject: FileSubject): SubjectInfo {
    return subject.drive ? driveInfo(subject.drive) : mailInfo(subject.mail, subject.part);
}

function driveInfo(path: DrivePath): SubjectInfo {
    return {
        key: `drive:${path.ownerId}:${path.mountId}:${path.id}`,
        name: path.name,
        mimeType: path.mimeType,
        size: path.size,
        embedUrl: getDriveEmbedUrl(path.ownerId, path.mountId, path.id, path.name, path.updatedAt),
        // Only a plain file has bytes to download; a container is a directory of dbs.
        downloadUrl:
            path.type === 'file' ? getDriveDownloadUrl(path.ownerId, path.mountId, path.id, path.updatedAt) : undefined,
        thumbnailUrl: path.thumbnail
            ? getDriveThumbnailUrl(path.ownerId, path.mountId, path.thumbnail, path.updatedAt)
            : undefined,
    };
}

function mailInfo(
    { ownerId, messageId, index }: MailPartRef,
    part: Pick<Attachment, 'contentType' | 'filename' | 'size'>,
): SubjectInfo {
    const name = mailAttachmentName(part, index);
    return {
        key: `mail:${ownerId}:${messageId}:${index}`,
        name,
        mimeType: part.contentType,
        size: part.size,
        embedUrl: getMailAttachmentEmbedUrl(ownerId, messageId, index, name),
        downloadUrl: getMailAttachmentUrl(ownerId, messageId, index, name),
    };
}

// A Drive file is copied on the server, and anything else is fetched from its download URL. Null for a subject with no
// bytes, such as a folder or an Eigen document.
export function importSourceOf(subject: FileSubject): FileImportSource | null {
    const { downloadUrl } = subjectInfo(subject);
    if (!downloadUrl) return null;
    const { drive } = subject;
    return drive
        ? { drive: { sourceOwnerId: drive.ownerId, sourceMountId: drive.mountId, sourcePathId: drive.id } }
        : { url: downloadUrl };
}

// The server resizes a Drive image. A mail part shows its original bytes, so it is an image only for a type the browser
// can decode.
export function getPreviewMode(subject: FileSubject): PreviewMode {
    const { name, mimeType: mime, size } = subjectInfo(subject);
    const isImage = subject.drive ? isImageMime(mime) || isExiftoolExtension(name) : BROWSER_IMAGE_MIMES.has(mime);
    if (isImage) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    if (mime === 'application/pdf') return 'pdf';
    if (isVCardFile(mime, name)) return 'vcard';
    if (isEmlFile(mime, name)) return 'eml';
    if (isIcsFile(mime, name)) return 'ics';
    // An Eigen mime on loose bytes is only the uploader's or the sender's word, so only a real container previews as one.
    const container = subject.drive !== undefined && isCollabType(subject.drive.type);
    const textMode = container ? getTextPreviewMode(mime, name) : getBytesTextPreviewMode(mime, name);
    if (textMode === null) return 'fallback';
    // Past the ceiling the text routes serve nothing; a container's size is its databases, not its body.
    if (!container && size > TEXT_PREVIEW_MAX_BYTES) return 'fallback';
    return 'text';
}
