// A series as the store holds it: its master and the dates the user set apart, moved, retitled or cancelled. The
// event writes read one before and after they change it, and an answer for one date reads that date through it, so
// every caller sees a date the same way: its own row when it has one, else the occurrence its master yields, which is
// also what a deleted date comes back as.

import type { CalendarEvent } from '@workspace/lib/types/calendar';
import { eq, or } from 'drizzle-orm';
import { ApiError } from '../core';
import { computeOccurrenceTimes } from '../ical/wall-clock';
import type { Calendar } from './calendar';
import * as schema from './schema';
import type { Series } from './types';

// The series `event` belongs to, whichever of its rows `event` is. A copy of single dates has no master, so each of its
// dates is a series of its own.
export function seriesOf(calendar: Calendar, event: CalendarEvent): Series {
    const masterId = event.parentEventId ?? event.id;
    const rows = calendar
        .joinedEvents(or(eq(schema.events.id, masterId), eq(schema.events.parentEventId, masterId)))
        .map((row) => calendar.toEvent(row));
    const master = rows.find((row) => row.id === masterId);
    if (!master) throw new ApiError(404, 'Event not found');
    return { master, dates: rows.filter((row) => row !== master) };
}

export function dateOf(series: Series, key: string): CalendarEvent {
    return series.dates.find((date) => date.recurrenceDate === key) ?? yieldedDate(series.master, key);
}

// The date as its series alone gives it. A deleted date's own row holds no text, guests or organizer.
export function yieldedDate(master: CalendarEvent, key: string): CalendarEvent {
    return { ...master, ...computeOccurrenceTimes(master, key), rrule: null, recurrenceDate: key };
}
