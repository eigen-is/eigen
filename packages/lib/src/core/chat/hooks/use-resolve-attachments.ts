// The attachments a chat message or a card holds before it is sent or saved. withDrivePicks stages what the user picks
// from Drive, and useResolveAttachments turns everything staged into attachments that can be stored, as the message is
// sent or the card saved. Doing it then and not at pick time means a file the user removes again never reaches the
// others. A file from the device is uploaded into the container's media folder. A file from Drive is copied there too,
// because every collaborator of the container must be able to read it. A chat hears of each file that lands, so it can
// take them back when its message fails.

import { useCallback } from 'react';
import type { AttachmentDraft, ChatAttachment } from '../../../types/chat';
import type { DrivePath } from '../../../types/drive';
import { isContainerType } from '../../../types/drive';
import { toAttachmentReference } from '../../../types/drive-reference';
import { useCopyToMediaFolder, useUploadFile } from '../../drive';

// A document stays where it is, so it waits as the link it will be stored as. A pick that waits already is skipped.
export function withDrivePicks(drafts: readonly AttachmentDraft[], paths: readonly DrivePath[]): AttachmentDraft[] {
    const picked = paths
        .filter(({ id }) => !drafts.some((draft) => typeof draft === 'object' && 'id' in draft && draft.id === id))
        .map((path) => (isContainerType(path.type) ? toAttachmentReference(path) : path));
    return [...drafts, ...picked];
}

export function useResolveAttachments(
    ownerId: string,
    mountId: string,
    mediaFolderId: string | null,
): (drafts: readonly AttachmentDraft[], onLanded?: (file: DrivePath) => void) => Promise<ChatAttachment[]> {
    const uploadFile = useUploadFile(ownerId, mountId);
    const { mutateAsync: copyToMediaFolder } = useCopyToMediaFolder(ownerId, mountId);

    return useCallback(
        async (drafts: readonly AttachmentDraft[], onLanded?: (file: DrivePath) => void): Promise<ChatAttachment[]> => {
            const resolve = async (draft: AttachmentDraft): Promise<ChatAttachment> => {
                if (typeof draft === 'string' || 'driveType' in draft) return draft;
                // The composer and the card form take a file only once the folder is known.
                if (!mediaFolderId) throw new Error('A file needs a media folder');
                const [landed] =
                    draft instanceof File
                        ? [await uploadFile.mutateAsync({ parentId: mediaFolderId, file: draft })]
                        : await copyToMediaFolder({ paths: [draft], mediaFolderId });
                onLanded?.(landed);
                return landed.name;
            };
            const resolving = drafts.map(resolve);
            // A failure waits for the rest, so the caller has heard of every file that landed.
            await Promise.allSettled(resolving);
            return Promise.all(resolving);
        },
        [uploadFile.mutateAsync, copyToMediaFolder, mediaFolderId],
    );
}
