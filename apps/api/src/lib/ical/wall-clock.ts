// Calendar time in a zone's wall clock: an RRULE expanded in local time, which keys it yields, an
// occurrence's start from its key, the day a series' rule counts from, and the `YYYY-MM-DD` key an override, an
// exclusion or an RSVP names an occurrence by. Callers such as the iCalendar parser, the builder and the calendar store
// share it. It sits on the format side of the one-way edge, so `calendar` imports `ical`, never the reverse.

// Deep import (not the @workspace/lib/calendar barrel) to keep React out of the API module graph.
import {
    localToUtc,
    occurrenceDateToString,
    utcToLocal,
    wallClockDate,
    wallClockRule,
} from '@workspace/lib/calendar/calendar-utils';
import type { Options } from 'rrule';
import { RRule } from 'rrule';
import type { EventToBuild } from './ical-component';
import { inYear, isExpandableRrule, MAX_OCCURRENCES, MAX_RECURRENCE_START, stepsAhead } from './recurrence-limits';

export const DAY_MS = 24 * 60 * 60 * 1000;

// Four digits, or `Date.parse` reads the year as no date.
export function recurrenceKey(year: number, month: number, day: number): string {
    if (year > 9999) throw new Error(`No recurrence key for year ${year}`);
    const pad = (n: number, width: number) => String(n).padStart(width, '0');
    return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

// The key of the day an instant falls on in a zone's wall clock, or in UTC without one.
export function recurrenceKeyIn(instant: Date, tz: string | null): string {
    if (!tz) return recurrenceKey(instant.getUTCFullYear(), instant.getUTCMonth() + 1, instant.getUTCDate());
    const { year, month, day } = utcToLocal(instant, tz);
    return recurrenceKey(year, month, day);
}

// `Date.parse` reads 30 February as 2 March, so only a date that comes back unchanged is a key.
export function parseRecurrenceKey(value: string): string | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T00:00:00Z`);
    return recurrenceKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()) === value ? value : null;
}

// The first `limit` dates of a rule in a window. A zoned rule iterates in wall-clock space and each hit converts back.
// The window stays in whatever space the caller asked in.
export function expandWallClock(
    rrule: string,
    dtstart: Date,
    tz: string | null,
    from: Date,
    to: Date,
    limit = MAX_OCCURRENCES,
): { startTime: Date; occurrenceDate: string }[] {
    // Nothing repeats past the last year a series may start in.
    if (from.getTime() > MAX_RECURRENCE_START) return [];

    const options = wallClockRule(rrule, tz);
    // An older version stored such a rule, and every read of its calendar would hang.
    if (!stepsAhead(options)) return [];
    const start = tz ? wallClockDate(dtstart, tz) : dtstart;
    const near = startNear(options, start, from);
    const isLater = near > start;

    return new RRule({ ...options, dtstart: isLater ? near : start })
        .between(from, to, true, (_d, len) => len < limit)
        .map((date) => ({
            startTime: tz ? fromWallClock(date, tz) : date,
            occurrenceDate: occurrenceDateToString(date),
        }));
}

// A start whole intervals away that yields the same dates from `from` on, so an old series costs no more than a new one.
// It stays a full period before `from`, because BYSETPOS counts wrong in a period cut by its start.
export function startNear({ freq, interval, count }: Partial<Options>, start: Date, from: Date): Date {
    if (count && count > 0) return start;
    const step = interval || 1;
    if (freq === RRule.DAILY || freq === RRule.WEEKLY) {
        const period = (freq === RRule.DAILY ? 1 : 7) * step * DAY_MS;
        const periods = Math.floor((from.getTime() - start.getTime()) / period) - 1;
        const near = new Date(start.getTime() + periods * period);
        // rrule counts wrong from a year before 1, and a long step can pass the first day a Date holds.
        return near.getUTCFullYear() > 0 ? near : start;
    }
    if (freq !== RRule.MONTHLY && freq !== RRule.YEARLY) return start;
    // Four years at a time keeps 29 February, except in 2100.
    const years = 4 * step;
    const jumps = Math.floor((from.getUTCFullYear() - 1 - start.getUTCFullYear()) / years);
    const moved = inYear(start, start.getUTCFullYear() + jumps * years);
    return moved.getUTCDate() === start.getUTCDate() ? moved : start;
}

// Which of `keys` a rule yields. A key past the most dates one expansion gives counts as one of them.
export function ruleYields(
    rrule: string | null,
    dtstart: Date,
    tz: string | null,
    keys: readonly string[],
): (key: string) => boolean {
    if (!rrule || !keys.length || !isExpandableRrule(rrule, tz ? wallClockDate(dtstart, tz) : dtstart)) {
        return () => false;
    }
    const days = keys.map((key) => Date.parse(key));
    const to = Math.min(Math.max(...days), MAX_RECURRENCE_START) + DAY_MS - 1;
    const dates = expandWallClock(rrule, dtstart, tz, new Date(Math.min(...days)), new Date(to));
    const yielded = new Set(dates.map(({ occurrenceDate }) => occurrenceDate));
    const last = dates.length === MAX_OCCURRENCES ? dates[MAX_OCCURRENCES - 1].occurrenceDate : null;
    return (key) => yielded.has(key) || (last !== null && key > last);
}

export function computeOccurrenceTimes(
    parent: Pick<EventToBuild, 'startTime' | 'endTime' | 'timezone' | 'rrule'>,
    recurrenceDate: string,
): { startTime: Date; endTime: Date } {
    const durationMs = parent.endTime.getTime() - parent.startTime.getTime();
    const startTime = occurrenceStart(parent.startTime, parent.timezone, parent.rrule, recurrenceDate);
    return { startTime, endTime: new Date(startTime.getTime() + durationMs) };
}

// A key names a day in the series' wall clock, and only BYHOUR, BYMINUTE and BYSECOND move its time from DTSTART's, so
// the start follows from the key with no walk of the rule. A rule with several times a day keys to the earliest.
export function occurrenceStart(dtstart: Date, tz: string | null, rrule: string | null, recurrenceDate: string): Date {
    const stated = tz ? wallClockDate(dtstart, tz) : dtstart;
    const rule = rrule ? RRule.parseString(rrule) : {};
    const earliest = (listed: number | number[] | null | undefined, own: number) => Math.min(...[listed ?? own].flat());
    const wall = new Date(`${recurrenceDate}T00:00:00Z`);
    wall.setUTCHours(
        earliest(rule.byhour, stated.getUTCHours()),
        earliest(rule.byminute, stated.getUTCMinutes()),
        earliest(rule.bysecond, stated.getUTCSeconds()),
    );
    return tz ? fromWallClock(wall, tz) : wall;
}

// The same clock time some days on in a zone, so a clock change between the two leaves the time as it was.
export function laterInZone(instant: Date, tz: string, days: number): Date {
    const { year, month, day, hour, minute, second } = utcToLocal(instant, tz);
    return localToUtc(tz, year, month, day + days, hour, minute, second);
}

// The day the expander reads the rule in, as a UTC midnight so two of them subtract to whole days.
export function seriesDay({
    startTime,
    allDay,
    timezone,
}: Pick<EventToBuild, 'startTime' | 'allDay' | 'timezone'>): Date {
    const { year, month, day } = utcToLocal(startTime, allDay || !timezone ? 'UTC' : timezone);
    return new Date(Date.UTC(year, month - 1, day));
}

export function fromWallClock(date: Date, tz: string): Date {
    return localToUtc(
        tz,
        date.getUTCFullYear(),
        date.getUTCMonth() + 1,
        date.getUTCDate(),
        date.getUTCHours(),
        date.getUTCMinutes(),
        date.getUTCSeconds(),
    );
}
