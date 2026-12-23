// Which events the list on Meet's start page shows: those with a link to a call, on each of its days. The same meeting
// can stand on two calendars, such as the viewer's own and a colleague's shared one, and shows once, or not at all once
// the viewer declined it.

import { dayEvents, getInviteStatus } from '@workspace/lib/calendar';
import type { CallLink } from '@workspace/lib/call';
import { findCallLink } from '@workspace/lib/call';
import type { CalendarEventOccurrence, CalendarPerson } from '@workspace/lib/types/calendar';

// `key` is the same on every calendar that holds the meeting.
export type ListedMeeting = { key: string; event: CalendarEventOccurrence; link: CallLink; pending: boolean };

export function meetingsOfDays(
    // The viewer's own first: of two copies only theirs surely has their answer.
    events: readonly CalendarEventOccurrence[],
    days: readonly Date[],
    viewer: CalendarPerson,
): { day: Date; meetings: ListedMeeting[] }[] {
    // Once per event and not per date, since a stranger can mail a huge description that repeats every hour.
    const links = new Map<string, CallLink | null>();
    for (const { id, location, description } of events) {
        if (!links.has(id)) links.set(id, findCallLink(location, description));
    }

    return days
        .map((day) => {
            const seen = new Set<string>();
            const meetings: ListedMeeting[] = [];
            for (const event of dayEvents(events, day)) {
                const link = links.get(event.id);
                if (!link || event.status === 'cancelled') continue;
                const key = `${event.startTime.getTime()} ${link.href}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const answer = getInviteStatus(event, viewer);
                if (answer !== 'declined') meetings.push({ key, event, link, pending: answer === 'pending' });
            }
            return { day, meetings };
        })
        .filter(({ meetings }) => meetings.length > 0);
}
