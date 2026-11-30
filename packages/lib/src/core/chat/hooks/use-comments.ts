// A document's comment index from the browser: the list of its threads' rows, and the two writes the server owns, a
// thread's status and its assignee, which take a reference. The comment lifecycle calls them for every host, and the
// chat's events invalidate the list.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { Reference } from '@workspace/lib/types/owner';
import { collabApi } from '../../api';
import { AppError, onMutationError } from '../../api-error';
import { commentKeys, invalidateComments } from './keys';

export function useComments(ownerId: string, mountId: string, containerId: string) {
    return useQuery({
        queryKey: commentKeys.list(ownerId, mountId, containerId),
        queryFn: async () => {
            const response = await collabApi({ ownerId })({ mountId })({ pathId: containerId }).comments.get();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        enabled: !!ownerId && !!mountId && !!containerId,
        staleTime: STALE_TIME.TWO_MINUTES,
    });
}

export function useResolveComment(ownerId: string, mountId: string, containerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({
            chatName,
            status,
            title,
        }: {
            chatName: string;
            status: 'resolved' | 'open';
            title?: string;
        }) => {
            const response = await collabApi({ ownerId })({ mountId })({ pathId: containerId })
                .comments({ chatName })
                .status.patch({ status, title });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => {
            invalidateComments(queryClient, ownerId, mountId, containerId);
        },
        onError: onMutationError,
    });
}

export function useAssignComment(ownerId: string, mountId: string, containerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({
            chatName,
            assignee,
            title,
        }: {
            chatName: string;
            assignee: Reference | null;
            title?: string;
        }) => {
            const response = await collabApi({ ownerId })({ mountId })({ pathId: containerId })
                .comments({ chatName })
                .assignee.patch({ assignee, title });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => {
            invalidateComments(queryClient, ownerId, mountId, containerId);
        },
        onError: onMutationError,
    });
}
