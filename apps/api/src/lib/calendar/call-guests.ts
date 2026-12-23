// The event behind a call: its title, and whether someone who wants to join is one of its guests. The guests are those
// of the whole series and those of the date closest to now, so whoever was invited once can't walk into every later
// date. A live call asks through the home relay each time its page does, so a guest added a moment ago counts at once.

import { isAttendee } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent, CalendarPerson } from '@workspace/lib/types/calendar';
import { and, eq, ne, sql } from 'drizzle-orm';
import { DAY_MS } from '../ical/wall-clock';
import type { Calendar } from './calendar';
import { expandRecurrence } from './recurrence';
import * as schema from './schema';

export type CallEvent = { title: string; invited: boolean };

// How far around now the dates of a series are looked for, in steps, so the usual weekly one is expanded for days only.
const REACH_MS = [8, 62, 2 * 366, 5 * 366].map((days) => days * DAY_MS);

export function eventOfCall(calendar: Calendar, meetingId: string, who: CalendarPerson | null): CallEvent | null {
    // The + keeps SQLite off the index on parentEventId, which it would pick over the one on callId and read nearly
    // every event through.
    const event = calendar
        .joinedEvents(and(eq(schema.resources.callId, meetingId), sql`+${schema.events.parentEventId} IS NULL`))
        .map((row) => calendar.toEvent(row))
        .find((row) => !row.invitation && row.status !== 'cancelled');
    if (!event) return null;
    return { title: event.title, invited: !!who && (lists(event, who) || isOnClosestDate(calendar, event, who)) };
}

function lists(event: CalendarEvent, who: CalendarPerson): boolean {
    return !!event.data?.attendees?.some((guest) => isAttendee(guest, who));
}

// Every date but an edited one has the guests of the series, so only the closest edited date can add someone, and only
// while no other date is closer. A series with dates the index leaves out can't tell that.
function isOnClosestDate(calendar: Calendar, series: CalendarEvent, who: CalendarPerson): boolean {
    const now = new Date();
    const { events } = schema;
    const seconds = Math.floor(now.getTime() / 1000);
    const closest = calendar.db
        .select({ id: events.id })
        .from(events)
        .innerJoin(schema.resources, eq(events.resourceId, schema.resources.id))
        .where(
            and(
                eq(events.parentEventId, series.id),
                ne(events.status, 'cancelled'),
                eq(schema.resources.hasUnindexedRecurrence, false),
            ),
        )
        .orderBy(sql`max(${events.startTime} - ${seconds}, ${seconds} - ${events.endTime}, 0)`)
        .limit(1)
        .get();
    if (!closest) return false;
    const [edited] = calendar.joinedEvents(eq(events.id, closest.id)).map((row) => calendar.toEvent(row));
    if (!lists(edited, who)) return false;

    const replaced = new Set(
        calendar.db
            .select({ key: events.recurrenceDate })
            .from(events)
            .where(eq(events.parentEventId, series.id))
            .all()
            .map(({ key }) => key),
    );
    const away = distance(edited, now);
    const length = series.endTime.getTime() - series.startTime.getTime();
    for (const reach of REACH_MS.map((most) => Math.min(most, away))) {
        const from = new Date(now.getTime() - reach - length);
        const dates = expandRecurrence(series, from, new Date(now.getTime() + reach));
        const others = dates.filter(({ occurrenceDate }) => !replaced.has(occurrenceDate));
        const isCloser = ({ startTime }: { startTime: Date }) =>
            distance({ startTime, endTime: new Date(startTime.getTime() + length) }, now) < away;
        if (others.some(isCloser)) return false;
        if (reach === away) break;
    }
    return true;
}

// How long until the date starts or since it ended, and nothing while it goes on.
function distance({ startTime, endTime }: Pick<CalendarEvent, 'startTime' | 'endTime'>, now: Date): number {
    return Math.max(startTime.getTime() - now.getTime(), now.getTime() - endTime.getTime(), 0);
}
