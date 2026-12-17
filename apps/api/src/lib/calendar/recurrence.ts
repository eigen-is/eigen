// A stored series on the calendar side: the occurrences of one master in a window, where its edited dates go when the
// organizer moves it, and how far an organizer's update may take a rule a guest shortened. The range reads, the event
// writes and the inbound invitation paths call it. The wall-clock arithmetic and the limits on a rule belong to the
// iCalendar layer.

// Deep import (not the @workspace/lib/calendar barrel) to keep React out of the API module graph.
import { laterInZone, occurrenceDateToString, seriesDay, truncateRRule } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent, CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import type { EventPatch } from '../ical/ical-component';
import type { ParsedEvent } from '../ical/ical-parse';
import type { RuleWalk } from '../ical/wall-clock';
import {
    computeOccurrenceTimes,
    DAY_MS,
    expandWallClock,
    ruleYields,
    wallClockDate,
    wallClockRule,
} from '../ical/wall-clock';
import type { Series } from './types';

// How far a monthly or yearly rule may take an edited date from the day its series moved it to.
const NEAREST_DAYS = 14;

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

// Where the organizer's move of a series takes each edited and cancelled date, by key: its own day while the new rule
// yields it, else as many days on as the series' first date moved, else, in a monthly or yearly rule, the yielded date
// nearest that one, at most two weeks off. A date with none goes (null), and of two on one key the one that stayed, else
// the one nearest its own target, wins. A date the old rule doesn't yield, such as an RDATE's, stays as it is, unnamed.
// An edited date at its old slot takes the new slot and another keeps its clock time, and one as long as the series
// stays as long as it is. `walked` is the old rule's walk over the dates' keys.
export function seriesMoves(
    before: Series,
    walked: RuleWalk,
    after: Pick<CalendarEvent, 'startTime' | 'endTime' | 'allDay' | 'timezone' | 'rrule'>,
): { moves: Map<string, string | null>; patches: Map<string, EventPatch> } {
    const from = before.master;
    const days = (seriesDay(after).getTime() - seriesDay(from).getTime()) / DAY_MS;
    const later = (key: string, n: number) => occurrenceDateToString(new Date(Date.parse(key) + n * DAY_MS));
    const near = /FREQ=(MONTHLY|YEARLY)/i.test(after.rrule ?? '') ? NEAREST_DAYS : 0;
    const held = before.dates.flatMap((date) => (date.recurrenceDate ? [{ date, key: date.recurrenceDate }] : []));
    const keys = held.map(({ key }) => key);
    const ahead = keys.flatMap((key) => [key, later(key, days + near)]);
    const { yields } = ruleYields(after.rrule, after.startTime, after.timezone, ahead);
    const moving = held.filter(({ key }) => walked.yields(key));
    const dates = moving.map(({ date, key }) => {
        const aim = later(key, days);
        const nearby = Array.from({ length: near }, (_, n) => [later(aim, -n - 1), later(aim, n + 1)]).flat();
        const to = [key, aim, ...nearby].find(yields);
        const off = to === key ? -1 : Math.abs(Date.parse(to ?? aim) - Date.parse(aim));
        return { date, key, to, off };
    });
    const moves = new Map<string, string | null>(moving.map(({ key }) => [key, null]));
    const taken = new Set(keys.filter((key) => !walked.yields(key)));
    const patches = new Map<string, EventPatch>();
    for (const { date, key, to } of dates.toSorted((a, b) => a.off - b.off)) {
        if (!to || taken.has(to)) continue;
        moves.set(key, to);
        taken.add(to);
        if (date.status === 'cancelled') continue;
        const atSlot = date.startTime.getTime() === computeOccurrenceTimes(from, key).startTime.getTime();
        const startTime = atSlot
            ? computeOccurrenceTimes(after, to).startTime
            : laterInZone(date.startTime, date.timezone ?? 'UTC', (Date.parse(to) - Date.parse(key)) / DAY_MS);
        const length = date.endTime.getTime() - date.startTime.getTime();
        const same = length === from.endTime.getTime() - from.startTime.getTime();
        const endTime = new Date(
            startTime.getTime() + (same ? after.endTime.getTime() - after.startTime.getTime() : length),
        );
        patches.set(key, { startTime, endTime, ...(atSlot && { allDay: after.allDay, timezone: after.timezone }) });
    }
    return { moves, patches };
}

// `cut` is the first date the guest's own "delete this and following" removed. An organizer's UNTIL before it stands,
// and any other end, a COUNT included, is cut there in the event's own UNTIL form, so nothing walks the rule.
export function constrainRRule(incoming: ParsedEvent, cut: string | null): string | null {
    if (!incoming.rrule || !cut) return incoming.rrule;
    const until = wallClockRule(incoming.rrule, incoming.timezone).until;
    if (until && occurrenceDateToString(until) < cut) return incoming.rrule;
    return truncateRRule(incoming.rrule, cut, incoming);
}
