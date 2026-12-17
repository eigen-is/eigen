// A series as the store holds it: its master and the dates the user set apart, moved, retitled or cancelled. The
// event writes read one before and after they change it, and an answer for one date reads that date through it, so
// every caller sees a date the same way: its own row when it has one, else the occurrence its master yields.

import type { CalendarEvent } from '@workspace/lib/types/calendar';
import { and, eq, or } from 'drizzle-orm';
import { ApiError } from '../core';
import { computeOccurrenceTimes } from '../ical/wall-clock';
import type { Calendar } from './calendar';
import * as schema from './schema';
import type { Series } from './types';

// One read of the series `event` belongs to, whichever of its rows `event` is. A copy of single dates has no master, so
// each of its dates is a series of its own.
export function seriesOf(calendar: Calendar, event: CalendarEvent): Series {
    const masterId = event.parentEventId ?? event.id;
    const rows = calendar
        .joinedEvents()
        .where(or(eq(schema.events.id, masterId), eq(schema.events.parentEventId, masterId)))
        .all()
        .map((row) => calendar.toEvent(row));
    const master = rows.find((row) => row.id === masterId);
    if (!master) throw new ApiError(404, 'Event not found');
    return { master, dates: rows.filter((row) => row !== master) };
}

export function dateOf(series: Series, key: string): CalendarEvent {
    return (
        series.dates.find((date) => date.recurrenceDate === key) ?? {
            ...series.master,
            ...computeOccurrenceTimes(series.master, key),
            rrule: null,
            recurrenceDate: key,
        }
    );
}

export function exceptionOf(
    calendar: Calendar,
    parentEventId: string,
    recurrenceDate: string | null,
): CalendarEvent | null {
    if (!recurrenceDate) return null;
    const row = calendar
        .joinedEvents()
        .where(and(eq(schema.events.parentEventId, parentEventId), eq(schema.events.recurrenceDate, recurrenceDate)))
        .get();
    return row ? calendar.toEvent(row) : null;
}

// Every exception a master holds, overrides and cancellations alike, in the order the file lists them.
export function exceptionsOf(calendar: Calendar, parentEventId: string): CalendarEvent[] {
    return calendar
        .joinedEvents()
        .where(eq(schema.events.parentEventId, parentEventId))
        .all()
        .map((row) => calendar.toEvent(row));
}
