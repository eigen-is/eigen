// Turns the attachments staged for a chat message or a card into ones it can store, as the message is sent or the card
// saved. Doing it then and not at pick time means a file the user removes again never reaches the others. A file from
// the device is uploaded into the container's media folder. A file from Drive is copied there too, because every
// collaborator of the container must be able to read it. A container, such as a document, stays a reference.

import { useCallback } from 'react';
import type { AttachmentDraft, ChatAttachment } from '../../../types/chat';
import { isContainerType } from '../../../types/drive';
import { toAttachmentReference } from '../../../types/drive-reference';
import { useCopyToMediaFolder, useUploadFile } from '../../drive';

export function useResolveAttachments(
    ownerId: string,
    mountId: string,
    mediaFolderId: string | null,
): (drafts: readonly AttachmentDraft[]) => Promise<ChatAttachment[]> {
    const uploadFile = useUploadFile(ownerId, mountId);
    const { mutateAsync: copyToMediaFolder } = useCopyToMediaFolder(ownerId, mountId);

    return useCallback(
        async (drafts: readonly AttachmentDraft[]): Promise<ChatAttachment[]> => {
            const resolve = async (draft: AttachmentDraft): Promise<ChatAttachment[]> => {
                if (draft instanceof File) {
                    if (!mediaFolderId) return [];
                    const uploaded = await uploadFile.mutateAsync({ parentId: mediaFolderId, file: draft });
                    return [uploaded.name];
                }
                if (typeof draft === 'string' || 'driveType' in draft) return [draft];
                if (isContainerType(draft.type)) return [toAttachmentReference(draft)];
                if (!mediaFolderId) return [];
                const [copied] = await copyToMediaFolder({ paths: [draft], mediaFolderId });
                return [copied.name];
            };
            return (await Promise.all(drafts.map(resolve))).flat();
        },
        [uploadFile.mutateAsync, copyToMediaFolder, mediaFolderId],
    );
}
