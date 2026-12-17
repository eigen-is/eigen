// A series as the store holds it: its master and the dates the user set apart, moved, retitled or cancelled. The
// event writes read one before and after they change it, and an answer for one date reads that date through it, so
// every caller sees a date the same way: its own row when it has one, else the occurrence its master yields.

import type { CalendarEvent } from '@workspace/lib/types/calendar';
import { and, eq, getTableColumns, or } from 'drizzle-orm';
import { ApiError } from '../core';
import { computeOccurrenceTimes } from '../ical/wall-clock';
import type { Calendar } from './calendar';
import * as schema from './schema';
import type { Series } from './types';

// One read of the series `event` belongs to, whichever of its rows `event` is. A copy of single dates has no master, so
// each of its dates is a series of its own. Every date is judged by its master's data, which is read once here rather
// than joined onto each date, as a series of thousands of guests lists them on every date.
export function seriesOf(calendar: Calendar, event: CalendarEvent): Series {
    const masterId = event.parentEventId ?? event.id;
    const rows = calendar.db
        .select({
            events: getTableColumns(schema.events),
            resources: { uri: schema.resources.uri, etag: schema.resources.etag },
        })
        .from(schema.events)
        .innerJoin(schema.resources, eq(schema.events.resourceId, schema.resources.id))
        .where(or(eq(schema.events.id, masterId), eq(schema.events.parentEventId, masterId)))
        .all();
    const head = rows.find((row) => row.events.id === masterId);
    if (!head) throw new ApiError(404, 'Event not found');
    const series = { id: masterId, data: head.events.data };
    const [master, ...dates] = [head, ...rows.filter((row) => row !== head)].map((row) =>
        calendar.toEvent({ ...row, series: row === head ? null : series }),
    );
    return { master, dates };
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
