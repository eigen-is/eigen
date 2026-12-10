// The query keys of the bell's list and badge, the refetch that follows a change, and the patch that writes this tab's
// change into the bell before it is sent. The notification hooks, the chat's auto-mark-read and the event stream use
// them.

import type { QueryClient } from '@tanstack/react-query';
import type { Notification } from '../../../types/notification';
import { isBulkChanging, patchCached } from '../../bulk';
import { oncePerBurst } from '../../debounce-per-owner';

export const notificationKeys = {
    all: ['notifications'] as const,
    owner: (ownerId: string) => [...notificationKeys.all, ownerId] as const,
    list: (ownerId: string) => [...notificationKeys.owner(ownerId), 'list'] as const,
    unreadCount: (ownerId: string) => [...notificationKeys.owner(ownerId), 'unread-count'] as const,
};

// Opening a chat reads each of its rows with its own request, and each read sends an event. A change from the bell
// still on its way holds the refetch, which would read the server before it lands; its own answer refetches next.
export const invalidateNotificationsSoon = oncePerBurst((queryClient, ownerId) => {
    if (isBulkChanging(queryClient, notificationKeys.owner(ownerId))) return;
    queryClient.invalidateQueries({ queryKey: notificationKeys.owner(ownerId) });
});

// The named rows read or gone, and the badge down by the unread ones among them. A read of every row empties the badge,
// whatever the list held.
export function patchNotifications(
    queryClient: QueryClient,
    ownerId: string,
    ids: readonly string[] | 'all',
    change: 'read' | 'dismiss',
): void {
    const named = (n: Notification) => ids === 'all' || ids.includes(n.id);
    const list = queryClient.getQueryData<Notification[]>(notificationKeys.list(ownerId)) ?? [];
    const unread = list.filter((n) => named(n) && !n.read).length;
    patchCached<Notification[]>(queryClient, { queryKey: notificationKeys.list(ownerId) }, (rows) =>
        change === 'dismiss'
            ? rows.filter((n) => !named(n))
            : rows.map((n) => (named(n) && !n.read ? { ...n, read: true } : n)),
    );
    patchCached<number>(queryClient, { queryKey: notificationKeys.unreadCount(ownerId) }, (count) => {
        if (ids === 'all') return 0;
        return unread > 0 ? Math.max(0, count - unread) : undefined;
    });
}
