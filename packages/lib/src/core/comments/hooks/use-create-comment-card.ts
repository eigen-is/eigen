// Raises a comment card: its thread in the document's chat folder first, then the host's anchor and the card in the
// Y.Doc, in one transaction so a peer gets both at once, and then its assignee if the form picked one. The comment
// lifecycle hands it to every host, and a board's duplicate drag calls it too.

import { useQueryClient } from '@tanstack/react-query';
import { useMyReference } from '@workspace/lib/auth';
import { invalidateComments, useAssignComment } from '@workspace/lib/chat';
import { useCreateDriveItem } from '@workspace/lib/drive';
import { nanoid } from 'nanoid';
import { useCallback, useRef } from 'react';
import type * as Y from 'yjs';
import type { CardAttachmentDraft, CommentCard, CommentMapName } from '../../../types/comments';
import type { Reference } from '../../../types/owner';
import { writeCardToDoc } from '../../collab/yjs-utils';
import { useResolveCardAttachments } from './use-resolve-card-attachments';

export type CreateCommentCardInput = {
    title?: string;
    description?: string;
    color?: string;
    attachments?: CardAttachmentDraft[];
    // null assigns nobody, as the form's own pick; undefined leaves the assignment alone.
    assignee?: Reference | null;
};

// Must be synchronous: whatever it awaits or defers runs outside the card's transaction. False refuses the card: none is
// written, the create resolves undefined and only the empty thread stays.
type AnchorInTransact = (card: CommentCard) => false | undefined;

export function useCreateCommentCard(
    ownerId: string,
    mountId: string,
    pathId: string,
    chatFolderId: string | null,
    mediaFolderId: string | null,
    doc: Y.Doc | null,
    mapName: CommentMapName = 'comments',
): (input?: CreateCommentCardInput, anchorInTransact?: AnchorInTransact) => Promise<CommentCard | undefined> {
    const queryClient = useQueryClient();
    const createChat = useCreateDriveItem('chat');
    const createChatRef = useRef(createChat);
    createChatRef.current = createChat;
    const resolveAttachments = useResolveCardAttachments(ownerId, mountId, mediaFolderId);
    const { mutate: assign } = useAssignComment(ownerId, mountId, pathId);
    const me = useMyReference();
    const meRef = useRef(me);
    meRef.current = me;

    return useCallback(
        async (
            input: CreateCommentCardInput = {},
            anchorInTransact?: AnchorInTransact,
        ): Promise<CommentCard | undefined> => {
            if (!doc || !chatFolderId) return undefined;

            // The attachments resolve first, so a failed upload stops the create before any card exists.
            const attachments = input.attachments?.length ? await resolveAttachments(input.attachments) : undefined;

            const fileName = `comment-${Date.now()}-${nanoid(6)}`;
            const chatPath = await createChatRef.current.mutateAsync({
                ownerId,
                mountId,
                parentId: chatFolderId,
                fileName,
            });

            const card: CommentCard = {
                id: nanoid(10),
                title: input.title ?? '',
                description: input.description ?? '',
                color: input.color,
                chatName: chatPath.name,
                creator: meRef.current,
                createdAt: Date.now(),
                attachments,
            };
            const written = doc.transact(() => {
                if (anchorInTransact?.(card) === false) return false;
                writeCardToDoc(doc, mapName, card);
                return true;
            });
            if (!written) return undefined;
            // Creating the chat wrote its index row on the server but sent no event. Without this refetch the new card
            // would have no row until the list goes stale.
            invalidateComments(queryClient, ownerId, mountId, pathId);
            if (input.assignee !== undefined) {
                assign({ chatName: card.chatName, assignee: input.assignee, title: card.title });
            }
            return card;
        },
        [queryClient, ownerId, mountId, pathId, doc, chatFolderId, mapName, resolveAttachments, assign],
    );
}
