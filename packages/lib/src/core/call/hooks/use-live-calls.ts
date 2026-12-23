// Which of some Meetings have a call going on now, and who is in it, for a list such as the one on Meet's start page. It
// asks the question the page of a call asks before somebody joins, about all those of one owner in one request, and
// nobody in a call sees it. It asks again and again while the page shows, since no event of the server tells about a call.

import { useQueries } from '@tanstack/react-query';
import { CALL_ASK_INTERVAL_MS, MAX_MEETINGS_ASKED } from '@workspace/lib/constants/call';
import type { CallAnswer, CallPerson, MeetingRef } from '@workspace/lib/types/call';
import { meetingKey } from '@workspace/lib/types/call';
import { askForCalls } from '../ask';
import { callKeys } from './keys';

// Nobody in `people` for someone who has to ask to be let in, since they aren't told who is there.
export type LiveCall = { alreadyIn: boolean; people: readonly CallPerson[] };

// By meetingKey.
export function useLiveCalls(meetings: readonly MeetingRef[]): ReadonlyMap<string, LiveCall> {
    const asked = Object.entries(Object.groupBy(meetings, ({ ownerId }) => ownerId)).map(([ownerId, own = []]) => {
        const ids = [...new Set(own.map(({ meetingId }) => meetingId))].slice(0, MAX_MEETINGS_ASKED);
        return { ownerId, ids };
    });
    const results = useQueries({
        queries: asked.map(({ ownerId, ids }) => ({
            queryKey: callKeys.live(ownerId, ids),
            queryFn: () => askForCalls(ownerId, ids),
            staleTime: CALL_ASK_INTERVAL_MS,
            refetchInterval: CALL_ASK_INTERVAL_MS,
        })),
    });
    const live = new Map<string, LiveCall>();
    for (const [i, { data, isError }] of results.entries()) {
        // The last answer stays when a later question fails, and nobody knows then who is still there.
        if (!data || isError) continue;
        const { ownerId, ids } = asked[i];
        for (const [n, answer] of data.entries()) {
            const call = answer && liveCallOf(answer);
            if (call) live.set(meetingKey({ ownerId, meetingId: ids[n] }), call);
        }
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
