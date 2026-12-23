// Which events the list on Meet's start page shows: those with a link to a call, on each of the coming days, until they
// end. The same meeting can stand on two calendars, such as the viewer's own and a colleague's shared one, and shows
// once, or not at all once the viewer declined it.

import { dayEvents, getInviteStatus } from '@workspace/lib/calendar';
import { findCallLink } from '@workspace/lib/call';
import type { CalendarEventOccurrence, CalendarPerson } from '@workspace/lib/types/calendar';

// `key` is the same on every calendar that holds the meeting.
export type UpcomingMeeting = { key: string; event: CalendarEventOccurrence; href: string };

export function upcomingMeetings(
    // The viewer's own first: of two copies only theirs surely has their answer.
    events: readonly CalendarEventOccurrence[],
    days: readonly Date[],
    viewer: CalendarPerson,
    now: Date,
): { day: Date; meetings: UpcomingMeeting[] }[] {
    // Once per event and not per date, since a stranger can mail a huge description that repeats every hour.
    const links = new Map<string, string | undefined>();
    for (const { id, location, description } of events) {
        if (!links.has(id)) links.set(id, findCallLink(location, description)?.href);
    }

    return days
        .map((day) => {
            const seen = new Set<string>();
            const meetings: UpcomingMeeting[] = [];
            for (const event of dayEvents(events, day)) {
                const href = links.get(event.id);
                if (!href || event.status === 'cancelled') continue;
                // An all-day event's end is a UTC midnight, and it lasts as long as the viewer's own day.
                if (!event.allDay && event.endTime <= now) continue;
                const key = `${event.startTime.getTime()} ${href}`;
                if (seen.has(key)) continue;
                seen.add(key);
                if (getInviteStatus(event, viewer) !== 'declined') meetings.push({ key, event, href });
            }
            return { day, meetings };
        })
        .filter(({ meetings }) => meetings.length > 0);
}
