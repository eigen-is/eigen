// An owner's Meetings, the links for a call that belongs to no document or chat, and what Meet's start page does with
// them: make one, change its title or who can join, and delete it.

import type { UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { callsApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { Meeting, MeetingAccess } from '@workspace/lib/types/call';
import { AppError, onMutationError } from '../../api-error';
import { callKeys, invalidateLiveCalls, invalidateMeetings } from './keys';

export function useMeetings(ownerId: string): UseQueryResult<Meeting[]> {
    return useQuery({
        queryKey: callKeys.meetings(ownerId),
        queryFn: async () => {
            const res = await callsApi({ ownerId }).meetings.get();
            if (res.error) throw new AppError(res);
            return res.data;
        },
        staleTime: STALE_TIME.TWO_MINUTES,
    });
}

export function useCreateMeeting(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (body: { title: string; access: MeetingAccess }) => {
            const res = await callsApi({ ownerId }).meetings.post(body);
            if (res.error) throw new AppError(res);
            return res.data;
        },
        onSuccess: () => invalidateMeetings(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useUpdateMeeting(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, ...change }: { id: string; title?: string; access?: MeetingAccess }) => {
            const res = await callsApi({ ownerId }).meetings({ meetingId: id }).patch(change);
            if (res.error) throw new AppError(res);
            return res.data;
        },
        onSuccess: () => {
            invalidateMeetings(queryClient, ownerId);
            invalidateLiveCalls(queryClient);
        },
        onError: onMutationError,
    });
}

export function useDeleteMeeting(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (id: string) => {
            const res = await callsApi({ ownerId }).meetings({ meetingId: id }).delete();
            if (res.error) throw new AppError(res);
        },
        onSuccess: () => {
            invalidateMeetings(queryClient, ownerId);
            invalidateLiveCalls(queryClient);
        },
        onError: onMutationError,
    });
}
