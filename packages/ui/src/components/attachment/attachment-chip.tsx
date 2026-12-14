// The chip of a file attached to a chat message or a card. It finds the file in Drive by its stored name, to show its
// original name and thumbnail, and a click opens the preview instead of a download.

import { useAttachmentSubjects } from '@workspace/lib/drive';
import { subjectInfo } from '@workspace/lib/file-subject';
import { usePreview } from '../preview-provider';
import { SimpleAttachmentChip } from './simple-attachment-chip';

type AttachmentChipProps = {
    fileName: string;
    ownerId: string;
    mountId: string;
    mediaFolderId: string;
    siblingFileNames?: string[];
};

export function AttachmentChip({ fileName, ownerId, mountId, mediaFolderId, siblingFileNames }: AttachmentChipProps) {
    const { subjectOf, subjectsOf } = useAttachmentSubjects(ownerId, mountId, mediaFolderId);
    const subject = subjectOf(fileName);
    const info = subject && subjectInfo(subject);
    const { openPreview } = usePreview();

    return (
        <SimpleAttachmentChip
            filename={subject?.drive?.details?.originalName || info?.name || fileName}
            mimeType={info?.mimeType}
            attachmentKey={fileName}
            downloadUrl={info?.downloadUrl ?? '#'}
            thumbnailUrl={info?.thumbnailUrl}
            onClick={(e) => {
                if (subject) {
                    e.preventDefault();
                    openPreview(subject, subjectsOf(siblingFileNames));
                }
            }}
        />
    );
}
