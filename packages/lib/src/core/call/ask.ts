// The question a call page asks on a clock of its own, in every state it can be in: may I be in this call? It is a
// plain call and no query, since the answer decides what the page does next and when it asks again.

import { callsApi } from '@workspace/lib/api';
import type { CallAnswer, CallQuestion, MeetingRef } from '@workspace/lib/types/call';
import { AppError } from '../api-error';

export async function askForCall({ ownerId, meetingId }: MeetingRef, question: CallQuestion): Promise<CallAnswer> {
    const res = await callsApi({ ownerId }).ask.post({ meetingId, ...question });
    if (res.error) throw new AppError(res);
    return res.data;
}
