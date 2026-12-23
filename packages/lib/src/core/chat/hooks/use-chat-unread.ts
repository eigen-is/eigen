// Unread state of chats and comments, read from the notification list. A Drive row asks which items hold an unread
// thread, a comment list asks which of its cards do, and an open chat or comment card marks its own notifications
// read while it is on screen.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Notification } from '@workspace/lib/types/notification';
import { useCallback, useEffect, useMemo } from 'react';
import { notificationApi } from '../../api';
import { invalidateNotificationsSoon, notificationKeys, patchNotifications } from '../../notification/hooks/keys';
import { useNotifications } from '../../notification/hooks/use-notifications';
import { chatThreadKey, parseChatNotificationThread } from '../../notification/tags';

// The thread an unread chat or comment notification names; null for a read row or another type.
function unreadThread(n: Notification) {
    return !n.read && n.tag ? parseChatNotificationThread(n.type, n.tag) : null;
}

function isUnreadForThread(n: Notification, key: string): boolean {
    const thread = unreadThread(n);
    return !!thread && chatThreadKey(thread) === key;
}

// The pathId a row shows its unread dot on: a comment's notification names the container, so the
// document holding the unread comment lights up, not the comment chat inside it.
export function useUnreadChatIds(userId: string): Set<string> {
    const { data: notifications = [] } = useNotifications(userId);
    return useMemo(() => {
        const ids = new Set<string>();
        for (const n of notifications) {
            const thread = unreadThread(n);
            if (thread) ids.add(thread.pathId);
        }
        return ids;
    }, [notifications]);
}

// The chat names of one container's comment cards that hold an unread thread, so each card shows its own dot.
export function useUnreadCommentChatNames(userId: string, containerPathId: string): ReadonlySet<string> {
    const { data: notifications = [] } = useNotifications(userId);
    return useMemo(() => {
        const names = new Set<string>();
        for (const n of notifications) {
            const thread = unreadThread(n);
            if (thread?.chatName && thread.pathId === containerPathId) names.add(thread.chatName);
        }
        return names;
    }, [notifications, containerPathId]);
}

// A comment card passes the container's pathId with its own chat name, the pair its notifications are tagged with.
export function useAutoMarkChatRead(userId: string, pathId: string, chatName?: string): void {
    const { data: notifications = [] } = useNotifications(userId);
    const markChatRead = useMarkChatRead(userId);
    const key = chatThreadKey({ pathId, chatName });

    const hasUnread = useMemo(() => notifications.some((n) => isUnreadForThread(n, key)), [notifications, key]);

    useEffect(() => {
        if (!hasUnread) return;
        const markReadWhenVisible = () => {
            if (document.visibilityState !== 'hidden') markChatRead(pathId, chatName);
        };
        markReadWhenVisible();
        document.addEventListener('visibilitychange', markReadWhenVisible);
        return () => document.removeEventListener('visibilitychange', markReadWhenVisible);
    }, [pathId, chatName, hasUnread, markChatRead]);
}

// Marked before the requests go, so the open thread doesn't mark the same rows again while they are sent. A failed read
// gets no toast, as the user never asked for it, and the bell's refetch shows its row unread again.
function useMarkChatRead(userId: string): (pathId: string, chatName?: string) => void {
    const queryClient = useQueryClient();
    const { mutate } = useMutation({
        mutationKey: notificationKeys.owner(userId),
        mutationFn: async (ids: readonly string[]) => {
            const api = notificationApi({ ownerId: userId });
            // A PATCH without a body can arrive chunked over HTTP/3, which the server refuses.
            await Promise.allSettled(ids.map((id) => api({ id }).read.patch({})));
        },
        onMutate: (ids) => patchNotifications(queryClient, userId, ids, 'read'),
        onSettled: () => invalidateNotificationsSoon(queryClient, userId),
    });

    return useCallback(
        (pathId: string, chatName?: string) => {
            const notifications = queryClient.getQueryData<Notification[]>(notificationKeys.list(userId)) ?? [];
            const key = chatThreadKey({ pathId, chatName });
            const toMark = notifications.filter((n) => isUnreadForThread(n, key));
            if (toMark.length > 0) mutate(toMark.map((n) => n.id));
        },
        [userId, queryClient, mutate],
    );
}
