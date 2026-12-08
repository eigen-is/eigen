// The label hooks of the address book: the list, and adding, renaming and deleting a label. Putting a label on cards
// or taking it off is a contact change, so it lives with the contact hooks.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { contactsApi } from '@workspace/lib/api';
import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { Label } from '@workspace/lib/types/label';
import { AppError, onMutationError } from '../../api-error';
import { invalidateLabelChanged, invalidateLabelCreated, labelKeys } from './keys';

export function useLabels() {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const ownerId = user?.id || '';

    return useQuery({
        queryKey: labelKeys.lists(ownerId),
        queryFn: async ({ signal }) => {
            const response = await contactsApi({ ownerId }).labels.get({ fetch: { signal } });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        staleTime: STALE_TIME.FIVE_MINUTES,
        enabled: !!ownerId && !isGuest,
    });
}

export function useAddLabel() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useMutation({
        mutationFn: async (labelData: Omit<Label, 'id'>) => {
            const response = await contactsApi({ ownerId }).labels.post(labelData);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateLabelCreated(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useUpdateLabel() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useMutation({
        mutationFn: async (updatedLabel: Label) => {
            const response = await contactsApi({ ownerId }).labels({ id: updatedLabel.id }).put({
                name: updatedLabel.name,
                color: updatedLabel.color,
            });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateLabelChanged(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useDeleteLabel() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useMutation({
        mutationFn: async (labelId: string) => {
            const response = await contactsApi({ ownerId }).labels({ id: labelId }).delete();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateLabelChanged(queryClient, ownerId),
        onError: onMutationError,
    });
}
