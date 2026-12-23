// Calendar time in a zone's wall clock: an RRULE read and expanded in local time, which keys it yields, an
// occurrence's start from its key, the day a series' rule counts from, and the `YYYY-MM-DD` key an override, an
// exclusion or an RSVP names an occurrence by. Callers such as the iCalendar parser, the builder and the calendar store
// share it. It sits on the format side of the one-way edge, so `calendar` imports `ical`, never the reverse.

// Deep import (not the @workspace/lib/calendar barrel) to keep React out of the API module graph.
import { localToUtc, occurrenceDateToString, utcToLocal } from '@workspace/lib/calendar/calendar-utils';
import type { Options } from 'rrule';
import { RRule } from 'rrule';
import type { EventToBuild } from './ical-component';
import { inYear, isExpandableRrule, MAX_OCCURRENCES, MAX_RECURRENCE_START } from './recurrence-limits';

export const DAY_MS = 24 * 60 * 60 * 1000;
const YEAR_MS = 365.25 * DAY_MS;
const WALK_YEARS = 100;
// 19 times the 146,097 days in 400 years, so a start up to 2200 stays before 9999.
const WALK_AHEAD_MS = 19 * 146_097 * DAY_MS;

// rrule's own tzid handling is broken, so expansion runs in this wall-clock space instead.
export function wallClockDate(date: Date, tz: string): Date {
    const local = utcToLocal(date, tz);
    return new Date(Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second));
}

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

// A zoned rule iterates in wall-clock space and each hit converts back. The window stays in whatever space the caller
// asked in.
export function expandWallClock(
    rrule: string,
    dtstart: Date,
    tz: string | null,
    from: Date,
    to: Date,
): { startTime: Date; occurrenceDate: string }[] {
    // A rule with a COUNT walks from DTSTART to the window, so a window this far out has no repeats.
    if (from.getTime() > MAX_RECURRENCE_START) return [];

    const options = wallClockRule(rrule, tz);
    const start = tz ? wallClockDate(dtstart, tz) : dtstart;

    // A rule with no date left walks on to rrule's last year, 9999. The calendar repeats every 400 years, weekdays
    // included, so the walk runs far ahead, where that year is near.
    const ahead = (date: Date) => new Date(date.getTime() + WALK_AHEAD_MS);
    const until = options.until && ahead(options.until);

    return new RRule({ ...options, until, dtstart: ahead(startNear(options, start, from)) })
        .between(ahead(from), ahead(to), true, (_d, len) => len < MAX_OCCURRENCES)
        .map((far) => {
            const date = new Date(far.getTime() - WALK_AHEAD_MS);
            return { startTime: tz ? fromWallClock(date, tz) : date, occurrenceDate: occurrenceDateToString(date) };
        });
}

// A later start that yields the same dates from `from` on, so an old series costs no more than a new one. It moves by
// whole intervals and stays a full period before `from`, because BYSETPOS counts wrong in a period cut by its start.
function startNear({ freq, interval, count }: Partial<Options>, start: Date, from: Date): Date {
    if (count) return start;
    const step = interval || 1;
    if (freq === RRule.DAILY || freq === RRule.WEEKLY) {
        const period = (freq === RRule.DAILY ? 1 : 7) * step * DAY_MS;
        const periods = Math.floor((from.getTime() - start.getTime()) / period) - 1;
        return periods > 0 ? new Date(start.getTime() + periods * period) : start;
    }
    if (freq !== RRule.MONTHLY && freq !== RRule.YEARLY) return start;
    // Four years at a time keeps 29 February, except in 2100.
    const years = 4 * step;
    const jumps = Math.floor((from.getUTCFullYear() - 1 - start.getUTCFullYear()) / years);
    const moved = inYear(start, start.getUTCFullYear() + Math.max(jumps, 0) * years);
    return moved.getUTCDate() === start.getUTCDate() ? moved : start;
}

// Which keys a rule yields, up to the last of `keys`, and how many it yields before one of them. A rule that rarely fires
// steps by the day, so the walk stops where an expansion would, or a century on.
export type RuleWalk = { yields: (key: string) => boolean; before: (key: string) => number };

export function ruleYields(rrule: string | null, dtstart: Date, tz: string | null, keys: readonly string[]): RuleWalk {
    const start = tz ? wallClockDate(dtstart, tz) : dtstart;
    if (!rrule || !isExpandableRrule(rrule, start)) return { yields: () => false, before: () => 0 };
    const cap = Math.min(start.getTime() + WALK_YEARS * YEAR_MS, MAX_RECURRENCE_START);
    const end = Math.min(Math.max(...keys.map((key) => Date.parse(key))) + DAY_MS, cap);
    let past: string | null = null;
    const yielded: string[] = [];
    new RRule({ ...wallClockRule(rrule, tz), dtstart: start }).all((date, len) => {
        if (len >= MAX_OCCURRENCES) past = occurrenceDateToString(date);
        else if (date.getTime() <= end) yielded.push(occurrenceDateToString(date));
        else if (end === cap) past = occurrenceDateToString(new Date(cap));
        return len < MAX_OCCURRENCES && date.getTime() <= end;
    });
    const set = new Set(yielded);
    const yields = (key: string) => set.has(key) || (past !== null && key > past);
    return { yields, before: (key) => yielded.filter((d) => d < key).length };
}

// RFC 5545 makes a UTC UNTIL beside a zoned start an instant, so it moves into the wall clock the rule steps in. A
// date-only or floating UNTIL names wall-clock time already, and rrule parses all three alike.
export function wallClockRule(rrule: string, tz: string | null): Partial<Options> {
    const options = RRule.parseString(rrule);
    if (tz && options.until && /UNTIL=\d{8}T\d{6}Z/i.test(rrule)) options.until = wallClockDate(options.until, tz);
    return options;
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
