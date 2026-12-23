// The requests of a call page. It asks on a clock of its own, in every state it can be in, so these are plain calls
// and no query: the answer decides what the page does next.

import { callsApi } from '@workspace/lib/api';
import type { CallAnswer, KnockAnswer, MeetingRef } from '@workspace/lib/types/call';
import { AppError, onMutationError } from '../api-error';

type CallQuestion = {
    visitor?: { key: string; name: string };
    join?: boolean;
    knock?: boolean;
    pass?: string;
    room?: string;
};

export async function askForCall({ ownerId, meetingId }: MeetingRef, question: CallQuestion): Promise<CallAnswer> {
    const res = await callsApi({ ownerId }).ask.post({ meetingId, ...question });
    if (res.error) throw new AppError(res);
    return res.data;
}

export async function answerKnock(
    { ownerId, meetingId }: MeetingRef,
    identity: string,
    answer: KnockAnswer,
): Promise<void> {
    const res = await callsApi({ ownerId }).answer.post({ meetingId, identity, answer });
    if (res.error) onMutationError(new AppError(res));
}

export async function removeFromCall({ ownerId, meetingId }: MeetingRef, identity: string): Promise<void> {
    const res = await callsApi({ ownerId }).remove.post({ meetingId, identity });
    if (res.error) onMutationError(new AppError(res));
}

export async function showInCall(
    { ownerId, meetingId }: MeetingRef,
    path: { ownerId: string; mountId: string; pathId: string } | null,
): Promise<void> {
    const res = await callsApi({ ownerId }).show.post({ meetingId, path });
    if (res.error) onMutationError(new AppError(res));
}
