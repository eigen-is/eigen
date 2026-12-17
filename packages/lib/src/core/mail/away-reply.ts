// How a person's away reply reads in the interface: its last day, and the one sentence on how it stands, such as until
// when it runs. Space's Mail settings and the line above Mail's list both show that sentence.

import { addDays } from '@workspace/lib/calendar';
import { formatDayMonth } from '@workspace/lib/date';
import type { AwayReply } from '@workspace/lib/types/settings';
import { awayReplyState } from '@workspace/lib/types/settings';

// The end is the midnight after the last day.
export function awayReplyLastDay(end: number): Date {
    return addDays(new Date(end), -1);
}

// Nothing for a reply that is off.
export function awayReplySentence(reply: AwayReply | undefined, now: number): string | undefined {
    const state = awayReplyState(reply, now);
    if (state === 'off') return undefined;
    const day = (date: Date) => formatDayMonth(date, { weekday: 'short' });
    if (state === 'scheduled' && reply?.start != null)
        return `Your away reply starts on ${day(new Date(reply.start))}.`;
    if (reply?.end == null) return 'Your away reply is on.';
    const lastDay = day(awayReplyLastDay(reply.end));
    return state === 'ended' ? `Your away reply ended on ${lastDay}.` : `Your away reply is on until ${lastDay}.`;
}
