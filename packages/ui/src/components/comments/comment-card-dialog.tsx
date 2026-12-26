// The open comment of the comment lifecycle bundle in the card dialog, for an editor that shows its comments in one,
// such as a board. It closes through the bundle, which takes ?chat= out of the URL, and it copies the thread's link.
// CommentLifecycleDialogs beside it asks before a delete. What it hands the card, the open comment and its writes, any
// other frame of the card takes too, such as the comments column.

import { getDriveShareUrl } from '@workspace/lib/api';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { CardDetailProps } from '../cards/card-detail';
import { CardDialog } from '../cards/card-dialog';
import type { CommentLifecycleBundle } from './use-comment-host';

type CommentCardDialogProps = {
    lifecycle: CommentLifecycleBundle;
    path: DrivePath;
    canWrite: boolean;
    // Whether the reply box takes the focus as the dialog opens.
    autoFocus?: boolean;
};

export function CommentCardDialog({ lifecycle, path, canWrite, autoFocus }: CommentCardDialogProps) {
    const { openCard, openEntry, setOpenCardId } = lifecycle;

    return (
        <CardDialog
            open={!!openCard || !!openEntry}
            onOpenChange={(open) => !open && setOpenCardId(null)}
            {...lifecycleCardDetailProps(lifecycle, path, canWrite)}
            autoFocus={autoFocus}
        />
    );
}

// The open comment of a lifecycle as CardDetail takes it, with its writes, for any frame, such as this dialog or the
// comments column.
export function lifecycleCardDetailProps(
    lifecycle: CommentLifecycleBundle,
    path: DrivePath,
    canWrite: boolean,
): Omit<CardDetailProps, 'children'> {
    const { updateCard, members, openCard, resolveComment, assignComment } = lifecycle;
    return {
        card: openCard,
        entry: lifecycle.openEntry,
        ownerId: path.ownerId,
        mountId: path.mountId,
        pathId: path.id,
        canWrite,
        deleted: lifecycle.openCardDeleted,
        isEditing: lifecycle.openCardEditing,
        onEditingChange: lifecycle.setOpenCardEditing,
        copyLinkUrl: openCard ? getDriveShareUrl(path, { chat: openCard.chatName }) : undefined,
        members,
        onUpdate: (patch) => {
            if (openCard) updateCard(openCard.id, patch);
        },
        onResolve: (chatName, next, title) => resolveComment.mutate({ chatName, status: next, title }),
        onAssign: (chatName, assignee, title) => assignComment.mutate({ chatName, assignee, title }),
        onDelete: lifecycle.requestDelete,
        onDraftChange: lifecycle.setHasDraft,
    };
}
