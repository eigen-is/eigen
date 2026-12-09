// The occurrences a calendar shows in a time window: single events as stored, each series expanded in memory,
// and the overrides in place of the occurrences they replace. Readers such as the range routes go through
// getEventsInRange, for one calendar or for every calendar of the Home. An override answers from its own times (RFC 4791 § 9.9), so moving one
// carries it out of the window it was expanded in.

import { occurrenceDateToString } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import { and, between, eq, gte, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import type { Calendar } from './calendar';
import { expandRecurrence } from './recurrence';
import * as schema from './schema';

// Bounds one series' expansion against a year-9999 span. Cut rather than refused, so a wide CalDAV sync gets data.
const MAX_EXPANSION_MS = 5 * 366 * 24 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
// Past this a key would spell a five-digit year, which sorts before every real one.
const LAST_KEY_MS = Date.UTC(9999, 11, 31);

export async function getEventsInRange(
    calendar: Calendar,
    from: Date,
    to: Date,
    calendarId?: string,
): Promise<CalendarEventOccurrence[]> {
    // Every index on events leads with the calendar, and SQLite scans the table for an IN list, so a read of the whole
    // Home asks each of its calendars in turn.
    const calendarIds = calendarId
        ? [calendarId]
        : calendar.db
              .select({ id: schema.calendars.id })
              .from(schema.calendars)
              .all()
              .map((row) => row.id);
    const overlaps = and(lte(schema.events.startTime, to), gte(schema.events.endTime, from));
    const results: CalendarEventOccurrence[] = [];

    for (const id of calendarIds) {
        const inCalendar = eq(schema.events.calendarId, id);
        const nonRecurring = calendar
            .joinedEvents()
            .where(and(inCalendar, isNull(schema.events.rrule), isNull(schema.events.parentEventId), overlaps))
            .all()
            .map((row) => calendar.toEvent(row));

        // A series starting after the window has no occurrence inside it; rrule never steps back before DTSTART.
        const isMasterInWindow = and(
            inCalendar,
            isNotNull(schema.events.rrule),
            isNull(schema.events.parentEventId),
            lte(schema.events.startTime, to),
        );
        const recurring = calendar
            .joinedEvents()
            .where(isMasterInWindow)
            .all()
            .map((row) => calendar.toEvent(row));

        // An override is read twice: by its key as the occurrence it replaces, and where it was moved to when its own
        // times overlap. A key is the start's date in the series' zone, within a day of its UTC date. The parents ride
        // as a subquery, since one bound variable per master would pass SQLite's cap on a large home.
        const longest = recurring.reduce(
            (most, event) => Math.max(most, event.endTime.getTime() - event.startTime.getTime()),
            0,
        );
        const firstKey = occurrenceDateToString(new Date(from.getTime() - longest - DAY_MS));
        const lastKey = occurrenceDateToString(new Date(Math.min(to.getTime() + DAY_MS, LAST_KEY_MS)));
        const masterIds = calendar.db.select({ id: schema.events.id }).from(schema.events).where(isMasterInWindow);
        const exceptions = calendar
            .joinedEvents()
            .where(
                and(
                    isNotNull(schema.events.parentEventId),
                    or(
                        and(
                            inArray(schema.events.parentEventId, masterIds),
                            between(schema.events.recurrenceDate, firstKey, lastKey),
                        ),
                        and(inCalendar, overlaps),
                    ),
                ),
            )
            .all()
            .map((row) => calendar.toEvent(row));

        const replacedByParent = new Map<string, Set<string>>();
        for (const { recurrenceDate, parentEventId } of exceptions) {
            if (!recurrenceDate || !parentEventId) continue;
            const keys = replacedByParent.get(parentEventId) ?? new Set<string>();
            replacedByParent.set(parentEventId, keys);
            keys.add(recurrenceDate);
        }

        for (const event of nonRecurring) {
            results.push({ ...event, occurrenceDate: occurrenceDateToString(event.startTime) });
        }

        for (const event of recurring) {
            const replaced = replacedByParent.get(event.id);
            // An occurrence that began before the window and still runs is in it, as a single event is.
            const opened = from.getTime() - (event.endTime.getTime() - event.startTime.getTime());
            const start = new Date(Math.max(event.startTime.getTime(), opened));
            const end = new Date(Math.min(to.getTime(), start.getTime() + MAX_EXPANSION_MS));
            for (const occurrence of expandRecurrence(event, start, end)) {
                if (!replaced?.has(occurrence.occurrenceDate)) results.push(occurrence);
            }
        }

        for (const exception of exceptions) {
            if (exception.status === 'cancelled') continue;
            if (exception.startTime > to || exception.endTime < from) continue;
            // The stored key, not the moved startTime: the FE round-trips occurrenceDate into scope='this' RSVPs.
            if (exception.recurrenceDate) results.push({ ...exception, occurrenceDate: exception.recurrenceDate });
        }
    }

    results.sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
    return results;
}

// The resources a window touches: one matches when an occurrence of it does.
export async function getResourceUrisInRange(
    calendar: Calendar,
    calendarId: string,
    from: Date,
    to: Date,
): Promise<Set<string>> {
    const occurrences = await getEventsInRange(calendar, from, to, calendarId);
    return new Set(occurrences.map((occurrence) => occurrence.uri));
}
