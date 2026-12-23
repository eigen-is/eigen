// The bell's list and badge, and the changes made from it. A change shows in the bell before it is sent, and the bell
// refetches once the change is answered, with the event each change sends, so a refused one comes back from the server.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import { notificationApi } from '../../api';
import { AppError, onMutationError } from '../../api-error';
import { invalidateNotificationsSoon, notificationKeys, patchNotifications } from './keys';

export function useNotifications(ownerId: string, enabled: boolean = true) {
    return useQuery({
        queryKey: notificationKeys.list(ownerId),
        queryFn: async () => {
            const response = await notificationApi({ ownerId }).get({ query: { limit: 50 } });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        enabled: !!ownerId && enabled,
        staleTime: STALE_TIME.ONE_MINUTE,
    });
}

export function useUnreadNotificationCount(ownerId: string) {
    return useQuery({
        queryKey: notificationKeys.unreadCount(ownerId),
        queryFn: async () => {
            const response = await notificationApi({ ownerId })['unread-count'].get();
            if (response.error) throw new AppError(response);
            return response.data.count;
        },
        enabled: !!ownerId,
        staleTime: STALE_TIME.ONE_MINUTE,
    });
}

export function useMarkNotificationRead(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationKey: notificationKeys.owner(ownerId),
        mutationFn: async (id: string) => {
            // A PATCH without a body can arrive chunked over HTTP/3, which the server refuses.
            const response = await notificationApi({ ownerId })({ id }).read.patch({});
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onMutate: (id) => patchNotifications(queryClient, ownerId, [id], 'read'),
        onSettled: () => invalidateNotificationsSoon(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useMarkAllNotificationsRead(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationKey: notificationKeys.owner(ownerId),
        mutationFn: async () => {
            const response = await notificationApi({ ownerId })['mark-all-read'].post();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onMutate: () => patchNotifications(queryClient, ownerId, 'all', 'read'),
        onSettled: () => invalidateNotificationsSoon(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useDismissNotification(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationKey: notificationKeys.owner(ownerId),
        mutationFn: async (id: string) => {
            const response = await notificationApi({ ownerId })({ id }).delete();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onMutate: (id) => patchNotifications(queryClient, ownerId, [id], 'dismiss'),
        onSettled: () => invalidateNotificationsSoon(queryClient, ownerId),
        onError: onMutationError,
    });
}
