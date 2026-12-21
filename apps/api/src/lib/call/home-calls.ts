// The question a live call asks of the Home that keeps its Meeting: the Meeting as it is now, or null once it is
// deleted. Callers ask through the home relay. This file imports types only, which `bun run check` gates.

import type { Meeting } from '@workspace/lib/types/call';
import type { Answerers } from '../home/home-relay';

export type CallQueries = {
    'call:meeting': { ask: { meetingId: string }; answer: Meeting | null };
};

export const answerCall: Answerers<CallQueries> = {
    'call:meeting': (home, ask) => home.calls.getMeeting(ask.meetingId),
};
