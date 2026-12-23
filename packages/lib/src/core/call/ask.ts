// The question a call page asks on a clock of its own, in every state it can be in: may I be in this call? It is a
// plain call and no query, since the answer decides what the page does next and when it asks again. A list of meetings
// asks it about all those of one owner at once, and only looks.

import { callsApi } from '@workspace/lib/api';
import type { CallAnswer, CallQuestion, MeetingRef } from '@workspace/lib/types/call';
import { AppError } from '../api-error';

// In the order of the ids, with null for a Meeting the server could not answer for.
export async function askForCalls(
    ownerId: string,
    meetingIds: readonly string[],
    question: CallQuestion = {},
): Promise<(CallAnswer | null)[]> {
    const res = await callsApi({ ownerId }).ask.post({ meetingIds: [...meetingIds], ...question });
    if (res.error) throw new AppError(res);
    return res.data;
}

export async function askForCall({ ownerId, meetingId }: MeetingRef, question: CallQuestion): Promise<CallAnswer> {
    const [answer] = await askForCalls(ownerId, [meetingId], question);
    if (!answer) throw new Error('The server gave no answer');
    return answer;
}
