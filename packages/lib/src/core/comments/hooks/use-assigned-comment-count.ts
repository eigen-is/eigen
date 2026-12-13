// The number on a document's comments button: the open comments assigned to this user that the document still uses.
// It is personal, not document-wide, because a count of every open comment would turn every viewer's badge red for
// threads that belong to someone else. The assignee is a reference, so it is compared with the viewer's own.

import { useMemo } from 'react';
import type { CommentEntry } from '../../../types/chat';
import type { CommentCard } from '../../../types/comments';
import type { Reference } from '../../../types/owner';

export function useAssignedCommentCount(
    cards: Readonly<Record<string, CommentCard>>,
    entries: readonly CommentEntry[],
    activeCardIds: ReadonlySet<string>,
    me: Reference | undefined,
): number {
    return useMemo(() => {
        if (!me) return 0;
        const activeChatNames = new Set<string>();
        for (const id of activeCardIds) {
            const chatName = cards[id]?.chatName;
            if (chatName) activeChatNames.add(chatName);
        }
        return entries.filter((e) => e.status === 'open' && e.assignee === me && activeChatNames.has(e.chatName))
            .length;
    }, [cards, entries, activeCardIds, me]);
}
