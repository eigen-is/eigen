// The requests of a call window. It asks on a clock of its own, in every state it can be in, so these are plain calls
// and no query: the answer decides what the window does next.

import { callsApi } from '@workspace/lib/api';
import type { CallAnswer, CallPlace, KnockAnswer } from '@workspace/lib/types/call';
import { AppError, onMutationError } from '../api-error';

export type CallQuestion = {
    visitor?: { key: string; name: string };
    knock?: boolean;
    pass?: string;
    room?: string;
};

function placeInOwner(place: CallPlace) {
    return place.meetingId === undefined
        ? { mountId: place.mountId, pathId: place.pathId }
        : { meetingId: place.meetingId };
}

export async function askForCall(place: CallPlace, question: CallQuestion): Promise<CallAnswer> {
    const res = await callsApi({ ownerId: place.ownerId }).ask.post({ place: placeInOwner(place), ...question });
    if (res.error) throw new AppError(res);
    return res.data;
}

export async function answerKnock(place: CallPlace, identity: string, answer: KnockAnswer): Promise<void> {
    const body = { place: placeInOwner(place), identity, answer };
    const res = await callsApi({ ownerId: place.ownerId }).answer.post(body);
    if (res.error) onMutationError(new AppError(res));
}

export async function removeFromCall(place: CallPlace, identity: string): Promise<void> {
    const res = await callsApi({ ownerId: place.ownerId }).remove.post({ place: placeInOwner(place), identity });
    if (res.error) onMutationError(new AppError(res));
}

export async function showInCall(
    place: CallPlace,
    path: { ownerId: string; mountId: string; pathId: string } | null,
): Promise<void> {
    const res = await callsApi({ ownerId: place.ownerId }).show.post({ place: placeInOwner(place), path });
    if (res.error) onMutationError(new AppError(res));
}
