// Makes a Meeting, the stored link of a call, in one owner's Home. Meet's start page calls it, such as from its New
// button. A calendar event gets its Meeting from the API with the save of the event, never from here.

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
