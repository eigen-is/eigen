// The filter on a document's comment list: which assignee, colors and status it shows. useCommentFilter holds one
// host's choice, which starts on the status the host picks, and matchesCommentFilter says whether a card passes. A host
// such as an editor owns the state and hands it to the comments column and the filter menu.

import { useCallback, useState } from 'react';
import type { CommentEntry } from '../../types/chat';
import type { CommentCard } from '../../types/comments';
import type { Reference } from '../../types/owner';

export type CommentAssigneeFilter = 'all' | 'me' | 'unassigned' | { ref: Reference };

// In the Status submenu's order.
export const COMMENT_STATUS_FILTERS = ['open', 'resolved', 'all'] as const;

type CommentFilter = {
    assignee: CommentAssigneeFilter;
    // No pick shows every color, so unticking the last one never hides every card.
    colors: ReadonlySet<string> | null;
    status: (typeof COMMENT_STATUS_FILTERS)[number];
};

export const COMMENT_STATUS_LABELS: Record<CommentFilter['status'], string> = {
    open: 'Open',
    resolved: 'Resolved',
    all: 'All',
};

const NO_FILTER: CommentFilter = { assignee: 'all', colors: null, status: 'all' };

export function useCommentFilter(startStatus: CommentFilter['status']): {
    filter: CommentFilter;
    setAssignee: (assignee: CommentAssigneeFilter) => void;
    toggleColor: (color: string) => void;
    setStatus: (status: CommentFilter['status']) => void;
    isActive: boolean;
    clear: () => void;
} {
    const [filter, setFilter] = useState<CommentFilter>({ ...NO_FILTER, status: startStatus });

    const setAssignee = useCallback(
        (assignee: CommentAssigneeFilter) => setFilter((current) => ({ ...current, assignee })),
        [],
    );
    const setStatus = useCallback(
        (status: CommentFilter['status']) => setFilter((current) => ({ ...current, status })),
        [],
    );
    const toggleColor = useCallback(
        (color: string) =>
            setFilter((current) => {
                const colors = new Set(current.colors);
                if (colors.has(color)) colors.delete(color);
                else colors.add(color);
                return { ...current, colors: colors.size ? colors : null };
            }),
        [],
    );
    const clear = useCallback(() => setFilter(NO_FILTER), []);

    const isActive = filter.assignee !== 'all' || filter.colors !== null || filter.status !== 'all';

    return { filter, setAssignee, toggleColor, setStatus, isActive, clear };
}

export function matchesCommentFilter(
    card: CommentCard,
    entry: CommentEntry | undefined,
    filter: CommentFilter,
    me: Reference | undefined,
): boolean {
    // A card with no entry yet is open and unassigned.
    const status = entry?.status ?? 'open';
    if (filter.status !== 'all' && status !== filter.status) return false;

    const assignee = entry?.assignee ?? null;
    if (filter.assignee === 'me' && (!me || assignee !== me)) return false;
    if (filter.assignee === 'unassigned' && assignee !== null) return false;
    if (typeof filter.assignee === 'object' && assignee !== filter.assignee.ref) return false;

    if (filter.colors && !filter.colors.has(card.color || '')) return false;
    return true;
}
