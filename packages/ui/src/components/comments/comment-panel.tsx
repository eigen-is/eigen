// A document's comment list, such as the comments column's: one card per comment the filter lets through, with a line
// saying how many it hides. Each card shows its title, its replies, status and assignee, and a dot while its thread
// holds an unread notification. A host may put a prefix before the title, such as another sheet's name. A card whose
// thread is gone shows the deleted state instead. The frame around it scrolls it, and opening a card is the host's to
// handle.

import { useAuth } from '@workspace/lib/auth';
import { useUnreadCommentChatNames } from '@workspace/lib/chat';
import type { CommentEntry } from '@workspace/lib/types/chat';
import type { CommentCard } from '@workspace/lib/types/comments';
import { MessageSquareOff } from 'lucide-react';
import { CommentCardTile } from './comment-card-tile';

// A comment the document anchors, with its thread's row once that exists.
export type ListedComment = { card: CommentCard; entry: CommentEntry | undefined };

type CommentPanelProps = {
    comments: readonly ListedComment[];
    // How many more the filter leaves out.
    hidden: number;
    titlePrefixes?: ReadonlyMap<string, string>;
    isCardDeleted: (card: CommentCard) => boolean;
    pathId: string;
    onClearFilters: () => void;
    onCommentClick?: (cardId: string) => void;
    onCommentContextMenu?: (e: React.MouseEvent, card: CommentCard, entry: CommentEntry | undefined) => void;
};

export function CommentPanel({
    comments,
    hidden,
    titlePrefixes,
    isCardDeleted,
    pathId,
    onClearFilters,
    onCommentClick,
    onCommentContextMenu,
}: CommentPanelProps) {
    const { user } = useAuth();
    const unreadChatNames = useUnreadCommentChatNames(user?.id ?? '', pathId);

    const hiddenLine = hidden > 0 && (
        <p className="text-2xs text-muted-foreground">
            {hidden} hidden ·{' '}
            <button type="button" className="text-primary hover:underline" onClick={onClearFilters}>
                Clear filters
            </button>
        </p>
    );

    if (comments.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                <MessageSquareOff className="mb-2 h-8 w-8 opacity-40" />
                <p className="text-xs">No comments</p>
                {hiddenLine && <div className="mt-2">{hiddenLine}</div>}
            </div>
        );
    }

    return (
        <>
            <div className="space-y-2 app-gutter">
                {comments.map(({ card, entry }) => {
                    const prefix = titlePrefixes?.get(card.id);
                    const title = card.title || 'Comment';
                    return (
                        <CommentCardTile
                            key={card.id}
                            card={card}
                            entry={entry}
                            title={prefix ? `${prefix} · ${title}` : title}
                            unread={unreadChatNames.has(card.chatName)}
                            deleted={isCardDeleted(card)}
                            onClick={() => onCommentClick?.(card.id)}
                            onContextMenu={
                                onCommentContextMenu ? (e) => onCommentContextMenu(e, card, entry) : undefined
                            }
                        />
                    );
                })}
            </div>
            {hiddenLine && <div className="app-gutter-x pb-3 text-center">{hiddenLine}</div>}
        </>
    );
}
