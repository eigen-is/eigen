// A document's comments column: the comments or activity list, which drills into one comment's thread in the same
// column, with "‹ Comments" back to the list. Where a thread is wider than the list, the column eases to it, and the
// list stays mounted under it, so back finds it scrolled where it was. The thread's actions sit in the bar, and Edit
// opens the card's form in a dialog. useCommentsColumn holds what it shows; a shell puts it at the right, or over a
// phone.

import { useMyReference } from '@workspace/lib/auth';
import type { useCommentFilter } from '@workspace/lib/comments';
import { matchesCommentFilter } from '@workspace/lib/comments';
import type { ActiveComments } from '@workspace/lib/types/comments';
import type { DrivePath } from '@workspace/lib/types/drive';
import { layoutPx } from '@workspace/ui/lib/layout-px';
import { cn } from '@workspace/ui/lib/utils';
import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useDialogPending } from '../../hooks/use-dialog-pending';
import { useDiscardChanges } from '../../hooks/use-discard-changes';
import type { CardDetailParts } from '../cards/card-detail';
import { CardDetail } from '../cards/card-detail';
import type { useContextMenu } from '../context-menu';
import { Dialog, DialogContent } from '../dialog';
import { DetailColumn } from '../layout/app/detail-column';
import { LeaveGuard } from '../layout/app/leave-guard';
import { LoadingState } from '../layout/app/loading-state';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { ActivityPanel } from './activity-panel';
import { lifecycleCardDetailProps } from './comment-card-dialog';
import { CommentFilterButton } from './comment-filter-button';
import type { CommentContextMenuItem } from './comment-menu-items';
import type { ListedComment } from './comment-panel';
import { CommentPanel } from './comment-panel';
import type { CommentLifecycleBundle } from './use-comment-host';
import type { CommentsColumnState } from './use-comments-column';

// The open thread's colored block sits this far below the column's top: under the bar and one gutter.
export function threadBlockTopPx(): number {
    return layoutPx('--app-toolbar-h') + layoutPx('--app-gutter-y');
}

type CommentsColumnProps = {
    column: CommentsColumnState;
    lifecycle: CommentLifecycleBundle;
    path: DrivePath;
    canWrite: boolean;
    filter: ReturnType<typeof useCommentFilter>;
    activeComments: ActiveComments;
    commentContextMenu: ReturnType<typeof useContextMenu<CommentContextMenuItem>>;
    // A canvas host, such as slides, adds a document-level comment from the list, anchored to no element. A host that
    // anchors each comment to its own content, such as docs, leaves it out.
    onAddComment?: () => void;
};

export function CommentsColumn({
    column,
    lifecycle,
    path,
    canWrite,
    filter,
    activeComments,
    commentContextMenu,
    onAddComment,
}: CommentsColumnProps) {
    const showComments = column.listPanel === 'comments';
    const { threadOpen } = column;
    const me = useMyReference();
    const { cards, allComments } = lifecycle;
    const { shown, hidden } = useMemo(() => {
        const byChatName = new Map(allComments.map((entry) => [entry.chatName, entry]));
        const shown: ListedComment[] = [];
        let hidden = 0;
        for (const cardId of activeComments.ids) {
            const card = cards[cardId];
            if (!card) continue;
            const entry = byChatName.get(card.chatName);
            if (matchesCommentFilter(card, entry, filter.filter, me)) shown.push({ card, entry });
            else hidden++;
        }
        return { shown, hidden };
    }, [cards, allComments, activeComments.ids, filter.filter, me]);

    const listActions = showComments && (
        <>
            {onAddComment && <TooltipButton icon={Plus} tooltipText="Add comment" onClick={onAddComment} />}
            <CommentFilterButton filter={filter} shown={shown.length} members={lifecycle.members} />
        </>
    );

    const list = showComments ? (
        <CommentPanel
            comments={shown}
            hidden={hidden}
            titlePrefixes={activeComments.titlePrefixes}
            isCardDeleted={lifecycle.isCardDeleted}
            pathId={path.id}
            onClearFilters={filter.clear}
            onCommentClick={column.openThread}
            onCommentContextMenu={(e, card, entry) => commentContextMenu.handleContextMenu(e, { card, entry })}
        />
    ) : (
        <ActivityPanel path={path} onOpenCard={column.openThread} onOpenChat={column.openChat} />
    );

    return (
        <CardDetail
            {...lifecycleCardDetailProps(lifecycle, path, canWrite)}
            autoFocus={column.focusComposer}
            onReveal={column.revealOpenCard}
        >
            {(thread) => (
                <DetailColumn
                    width={column.width}
                    rightSlot
                    title={showComments ? 'Comments' : 'Activity'}
                    onBack={threadOpen ? column.back : undefined}
                    actions={threadOpen ? thread?.actions : listActions}
                    onClose={column.close}
                    fill
                >
                    {/* Each level is laid out at its own width from the first frame, so the column clips it while it
                        eases between them and no text rewraps. */}
                    <div className="relative h-full">
                        {/* Invisible, not unmounted or display: none, so back finds its scroll. */}
                        <div
                            className={cn(
                                'app-panel absolute inset-y-0 left-0 overflow-y-auto',
                                threadOpen && 'invisible',
                            )}
                        >
                            {list}
                        </div>
                        {threadOpen && (
                            <div
                                className={cn(
                                    column.width === 'detail' ? 'app-detail' : 'app-panel',
                                    'absolute inset-y-0 left-0 flex flex-col bg-background',
                                )}
                            >
                                {!thread ? (
                                    <LoadingState />
                                ) : thread.deleted ? (
                                    <div className="app-gutter">{thread.body}</div>
                                ) : (
                                    thread.body
                                )}
                            </div>
                        )}
                    </div>
                    <CommentEditDialog
                        editForm={thread?.editForm ?? null}
                        onEditingChange={lifecycle.setOpenCardEditing}
                    />
                </DetailColumn>
            )}
        </CardDetail>
    );
}

// The open card's edit form, in a dialog over the column. A save ends the edit once it lands, and a close, or a
// navigation that would close or switch the card, asks "Discard changes?" once the form changed.
function CommentEditDialog({
    editForm,
    onEditingChange,
}: {
    editForm: CardDetailParts['editForm'];
    onEditingChange: (editing: boolean) => void;
}) {
    const open = !!editForm;
    const { pending, run } = useDialogPending({ open, onOpenChange: onEditingChange });
    const [changed, setChanged] = useState(false);
    const discard = useDiscardChanges({ open, changed, pending, onDiscard: () => onEditingChange(false) });
    return (
        <>
            <Dialog open={open} onOpenChange={discard.onOpenChange}>
                <DialogContent onFocus={discard.onFocus}>
                    {editForm?.({ pending, run, onChangedChange: setChanged, dialogTitle: 'Edit comment' })}
                </DialogContent>
            </Dialog>
            {discard.dialog}
            <LeaveGuard active={open && changed} />
        </>
    );
}
