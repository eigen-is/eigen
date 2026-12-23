// Making a Meeting, the stored link of a call, such as from the New button on Meet's start page.

import { useMutation } from '@tanstack/react-query';
import { callsApi } from '@workspace/lib/api';
import type { MeetingAccess } from '@workspace/lib/types/call';
import { AppError, onMutationError } from '../../api-error';

export function useCreateMeeting(ownerId: string) {
    return useMutation({
        mutationFn: async (body: { title: string; access: MeetingAccess }) => {
            const res = await callsApi({ ownerId }).meetings.post(body);
            if (res.error) throw new AppError(res);
            return res.data;
        },
        onError: onMutationError,
    });
}
