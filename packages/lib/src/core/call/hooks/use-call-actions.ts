// What someone in a call does to the others: answer a knock, remove a person, or show everyone a document. The media
// server tells every page of the call about it, so nothing here refreshes a cache.

import { useMutation } from '@tanstack/react-query';
import { callsApi } from '@workspace/lib/api';
import type { KnockAnswer, MeetingRef } from '@workspace/lib/types/call';
import type { DrivePathRef } from '@workspace/lib/types/drive';
import { AppError, onMutationError } from '../../api-error';

export function useAnswerKnock({ ownerId, meetingId }: MeetingRef) {
    return useMutation({
        mutationFn: async (body: { identity: string; answer: KnockAnswer }) => {
            const res = await callsApi({ ownerId }).answer.post({ meetingId, ...body });
            if (res.error) throw new AppError(res);
        },
        onError: onMutationError,
    });
}

export function useRemoveFromCall({ ownerId, meetingId }: MeetingRef) {
    return useMutation({
        mutationFn: async (identity: string) => {
            const res = await callsApi({ ownerId }).remove.post({ meetingId, identity });
            if (res.error) throw new AppError(res);
        },
        onError: onMutationError,
    });
}

export function useShowInCall({ ownerId, meetingId }: MeetingRef) {
    return useMutation({
        // Null shows nothing any more.
        mutationFn: async (path: DrivePathRef | null) => {
            const res = await callsApi({ ownerId }).show.post({ meetingId, path });
            if (res.error) throw new AppError(res);
        },
        onError: onMutationError,
    });
}
