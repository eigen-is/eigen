// Which of some Meetings have a call going on now, and who is in it, for a list such as the one on Meet's start page. It
// asks the question the page of each call asks before somebody joins, which nobody in the call sees. It asks again and
// again while the page shows, since no event of the server tells about a call.

import { useQueries } from '@tanstack/react-query';
import { CALL_ASK_INTERVAL_MS } from '@workspace/lib/constants/call';
import type { CallAnswer, CallPerson, MeetingRef } from '@workspace/lib/types/call';
import { meetingKey } from '@workspace/lib/types/call';
import { askForCall } from '../ask';
import { callKeys } from './keys';

// Nobody in `people` for someone who has to ask to be let in, since they aren't told who is there.
export type LiveCall = { alreadyIn: boolean; people: readonly CallPerson[] };

// By meetingKey.
export function useLiveCalls(meetings: readonly MeetingRef[]): ReadonlyMap<string, LiveCall> {
    const asked = [...new Map(meetings.map((meeting) => [meetingKey(meeting), meeting]))];
    const answers = useQueries({
        queries: asked.map(([, meeting]) => ({
            queryKey: callKeys.live(meeting),
            queryFn: () => askForCall(meeting, {}),
            staleTime: CALL_ASK_INTERVAL_MS,
            refetchInterval: CALL_ASK_INTERVAL_MS,
        })),
    });
    const live = new Map<string, LiveCall>();
    for (const [i, { data, isError }] of answers.entries()) {
        // The last answer stays when a later question fails, and nobody knows then who is still there.
        const call = data && !isError && liveCallOf(data);
        if (call) live.set(asked[i][0], call);
    }
    return live;
}

export function liveCallOf(answer: CallAnswer): LiveCall | null {
    if (answer.status === 'not-started' || answer.status === 'ended' || answer.status === 'sign-in') return null;
    if (answer.status !== 'ready') return { alreadyIn: false, people: [] };
    const people = answer.call?.people ?? [];
    // A call that nobody started yet is ready too, for whoever may start it.
    return people.length > 0 || answer.alreadyIn ? { alreadyIn: answer.alreadyIn, people } : null;
}
