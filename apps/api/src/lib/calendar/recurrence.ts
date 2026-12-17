// A stored series on the calendar side: the occurrences of one master in a window, where its edited dates go when the
// organizer moves it, and how far an organizer's update may take a rule a guest shortened. The range reads, the event
// writes and the inbound invitation paths call it. The wall-clock arithmetic and the limits on a rule belong to the
// iCalendar layer.

// Deep import (not the @workspace/lib/calendar barrel) to keep React out of the API module graph.
import { occurrenceDateToString, seriesDay, truncateRRule } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent, CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import type { ParsedEvent } from '../ical/ical-parse';
import { expandWallClock, ruleYields, wallClockDate, wallClockRule } from '../ical/wall-clock';

const DAY_MS = 24 * 60 * 60 * 1000;

type SeriesStart = Pick<CalendarEvent, 'startTime' | 'allDay' | 'timezone' | 'rrule'>;

export function expandRecurrence(event: CalendarEvent, rangeStart: Date, rangeEnd: Date): CalendarEventOccurrence[] {
    if (!event.rrule) return [];

    const durationMs = event.endTime.getTime() - event.startTime.getTime();
    const tz = event.timezone;
    // A zoned rule iterates in wall-clock space, so the window is padded a day each way for the offset and filtered
    // back after.
    const from = tz ? wallClockDate(new Date(rangeStart.getTime() - 86400_000), tz) : rangeStart;
    const to = tz ? wallClockDate(new Date(rangeEnd.getTime() + 86400_000), tz) : rangeEnd;

    const results: CalendarEventOccurrence[] = [];
    for (const { startTime, occurrenceDate } of expandWallClock(event.rrule, event.startTime, tz, from, to)) {
        if (startTime < rangeStart || startTime > rangeEnd) continue;
        results.push({
            ...event,
            startTime,
            endTime: new Date(startTime.getTime() + durationMs),
            occurrenceDate,
        });
    }
    return results;
}

// Where the organizer's move of a series takes each of its edited and cancelled dates, by key: the same day while the new
// rule yields it, else as many days on as the series' first date moved, else, in a monthly rule, the date it yields in
// that month. A key with none is left out, and its date goes.
export function seriesMoves(from: SeriesStart, to: SeriesStart, keys: readonly string[]): Map<string, string> {
    const days = (seriesDay(to).getTime() - seriesDay(from).getTime()) / DAY_MS;
    const later = (key: string, n: number) => occurrenceDateToString(new Date(Date.parse(key) + n * DAY_MS));
    const month = (key: string) => Array.from({ length: 31 }, (_, i) => later(`${key.slice(0, 8)}01`, i));
    const ahead = keys.flatMap((key) => [key, later(key, days + 31)]);
    const yields = ruleYields(to.rrule, to.startTime, to.allDay ? null : to.timezone, ahead);
    const monthly = /FREQ=MONTHLY/i.test(to.rrule ?? '');
    const moves = new Map<string, string>();
    for (const key of keys) {
        const moved = later(key, days);
        const inMonth = monthly
            ? month(moved).find((day) => day.startsWith(moved.slice(0, 7)) && yields(day))
            : undefined;
        const target = [key, moved].find(yields) ?? inMonth;
        if (target) moves.set(key, target);
    }
    return moves;
}

// `cut` is the first date the guest's own "delete this and following" removed. An organizer's UNTIL before it stands,
// and any other end, a COUNT included, is cut there in the event's own UNTIL form, so nothing walks the rule.
export function constrainRRule(incoming: ParsedEvent, cut: string | null): string | null {
    if (!incoming.rrule || !cut) return incoming.rrule;
    const until = wallClockRule(incoming.rrule, incoming.timezone).until;
    if (until && occurrenceDateToString(until) < cut) return incoming.rrule;
    return truncateRRule(incoming.rrule, cut, incoming);
}
