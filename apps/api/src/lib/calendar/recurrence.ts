// A stored series on the calendar side: its occurrences in a window, where its rule and its edited dates go when the
// organizer moves it or picks another rule, and how a rule is made to fit its start or to end before a date. The range
// reads, the event writes and the inbound invitation paths call it. The wall-clock arithmetic and the limits on a rule
// belong to the iCalendar layer.

// Deep import (not the @workspace/lib/calendar barrel) to keep React out of the API module graph.
import {
    nthWeekdayOfMonth,
    occurrenceDateToString,
    wallClockDate,
    wallClockRule,
} from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent, EventInRange } from '@workspace/lib/types/calendar';
import type { Options } from 'rrule';
import { RRule, Weekday } from 'rrule';
import { ApiError } from '../core';
import type { ParsedEvent } from '../ical/ical-parse';
import { isExpandableRrule, MAX_DATES_IN_RANGE, MAX_RECURRENCE_START } from '../ical/recurrence-limits';
import {
    DAY_MS,
    expandWallClock,
    fromWallClock,
    laterInZone,
    ruleYields,
    seriesDay,
    startNear,
} from '../ical/wall-clock';
import type { Series } from './types';

export function expandRecurrence(event: CalendarEvent, rangeStart: Date, rangeEnd: Date): EventInRange['dates'] {
    if (!event.rrule) return [];

    const tz = event.timezone;
    // A zoned rule iterates in wall-clock space, so the window is padded a day each way for the offset and filtered
    // back after.
    const from = tz ? wallClockDate(new Date(rangeStart.getTime() - DAY_MS), tz) : rangeStart;
    const to = tz ? wallClockDate(new Date(rangeEnd.getTime() + DAY_MS), tz) : rangeEnd;

    return expandWallClock(event.rrule, event.startTime, tz, from, to, MAX_DATES_IN_RANGE).filter(
        ({ startTime }) => startTime >= rangeStart && startTime <= rangeEnd,
    );
}

export type Schedule = Pick<CalendarEvent, 'startTime' | 'endTime' | 'allDay' | 'timezone' | 'rrule'>;

// Where a move takes a day of its series.
type Along = (day: Date) => Date;

// Whether a series' rule, as it was before the edit, yields a date by its key.
export type Yields = ReturnType<typeof ruleYields>;

// The new key of each edited or cancelled date by its old one, null for a date that goes.
export type Moves = Map<string, string | null>;

export function lengthOf({ startTime, endTime }: Pick<CalendarEvent, 'startTime' | 'endTime'>): number {
    return endTime.getTime() - startTime.getTime();
}

// A series moves when its start, all-day, zone, rule or length changes, and then its edited and cancelled dates go
// with it.
export function isSeriesMove(before: Schedule, after: Schedule): boolean {
    return (
        after.startTime.getTime() !== before.startTime.getTime() ||
        after.allDay !== before.allDay ||
        after.timezone !== before.timezone ||
        after.rrule !== before.rrule ||
        lengthOf(after) !== lengthOf(before)
    );
}

// The dates of a series that moves under the rule it keeps.
export function seriesMoves({ dates }: Series, yielded: Yields, after: Schedule, opened: string, along: Along): Moves {
    const placeOf = (key: string) => occurrenceDateToString(along(new Date(key)));
    const keys = dates.flatMap((date) => date.recurrenceDate ?? []);
    const edited = new Set(dates.flatMap((date) => (date.status !== 'cancelled' && date.recurrenceDate) || []));
    const goal = placeOf(opened);
    const yields = ruleYields(after.rrule, after.startTime, after.timezone, [goal, ...keys, ...keys.map(placeOf)]);

    const places = new Map<string, string>();
    const taken = new Set<string>();
    const claim = (key: string, place: string) => {
        if (places.has(key) || taken.has(place)) return;
        places.set(key, place);
        taken.add(place);
    };
    // One day holds one edited date, and a cancelled one gives way. The opened date leaves another's day to it and keeps
    // its own key, under which it still shows where the user put it.
    const isFree = !edited.has(goal) || yielded(goal);
    if (yielded(opened) && yields(goal) && (isFree || edited.has(opened))) claim(opened, isFree ? goal : opened);
    for (const group of [edited, keys]) {
        for (const key of group) if (!yielded(key)) claim(key, key);
        for (const key of group) if (yields(placeOf(key))) claim(key, placeOf(key));
    }
    const moving = keys.filter((key) => yielded(key) || !places.has(key));
    return new Map(moving.map((key) => [key, places.get(key) ?? null]));
}

// The dates of a series that takes another rule: each stays on its day, if the new rule has it. The date the user opened
// becomes that of `day`, where a cancelled date makes way for it and an edited one stays.
export function pickedMoves({ dates }: Series, yielded: Yields, after: Schedule, opened: string, day: string): Moves {
    const keys = dates.flatMap((date) => date.recurrenceDate ?? []);
    const isEdited = (key: string) => dates.some((date) => date.recurrenceDate === key && date.status !== 'cancelled');
    const yields = ruleYields(after.rrule, after.startTime, after.timezone, [day, ...keys]);
    const moves: Moves = new Map(keys.filter(yielded).map((key) => [key, yields(key) ? key : null]));
    if (day === opened || !yields(day) || isEdited(day)) return moves;
    moves.set(day, null);
    if (isEdited(opened)) moves.set(opened, day);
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

export function truncateRRule(rrule: string, cutDate: string, series: Pick<Schedule, 'allDay' | 'timezone'>): string {
    const options = RRule.parseString(rrule);
    delete options.count;
    return endBefore(options, new Date(cutDate), series);
}

export function withoutEnd(rrule: string): string {
    return ruleText({ ...RRule.parseString(rrule), count: null, until: null });
}

// Whether two rules repeat alike from one start, whatever their ends and spelling. rrule fills in the day of a rule that
// names none, which is its start's.
export function repeatsAlike(one: string, other: string, start: Date): boolean {
    const filled = (rrule: string) =>
        ruleText(new RRule({ ...RRule.parseString(rrule), count: null, until: null, dtstart: start }).options);
    return filled(one) === filled(other);
}

// The rule of a pick or a move, made to fit its event. The start goes to the first day it names, since Eigen would hide
// a start other clients show. An interval counts from `counted`, a date the rule keeps, never before that start.
export function settleRule<T extends Schedule>(event: T, counted?: Date): T {
    const { rrule, startTime, allDay } = event;
    if (!rrule) return event;
    const zone = allDay ? null : event.timezone;
    const day = seriesDay(event);
    const days = daysBetween(day, firstFrom(rrule, day, counted));
    const start = days ? laterInZone(startTime, zone ?? 'UTC', days) : startTime;
    const end = new Date(start.getTime() + lengthOf(event));

    const options = RRule.parseString(rrule);
    const isDate = !/UNTIL=\d{8}T/i.test(rrule);
    const settled = options.until && isDate !== allDay ? endBefore(options, daysAfter(options.until, 1), event) : rrule;
    const { until } = wallClockRule(settled, zone);
    const wall = zone ? wallClockDate(start, zone) : start;
    // A rule that yields no date would leave the event on no day at all.
    if (until && until < wall) throw new ApiError(400, "The event can't stop repeating before it starts");
    // The index would keep the event without such a rule, so it would stop repeating without a word.
    if (!isExpandableRrule(settled, wall)) {
        throw new ApiError(400, "This event can't repeat like that. Repeat it fewer times or on other days.");
    }
    return { ...event, startTime: start, endTime: end, rrule: settled };
}

// The first day from `day` on that a rule names, or `day` when it names none. Its interval counts from `counted`, and
// without one no week, month or year is skipped.
export function firstFrom(rrule: string, day: Date, counted?: Date): Date {
    const start = counted ?? day;
    const rule = { ...RRule.parseString(rrule), count: null, until: null, ...(!counted && { interval: 1 }) };
    if (!isExpandableRrule(ruleText(rule), start)) return day;
    const first = new RRule({ ...rule, dtstart: startNear(rule, start, day) }).after(day, true);
    return first ? daysAfter(first, 0) : day;
}

// A kept rule after the user moved one date of its series, the day it then starts, and where its other days go along.
export function movedRule(
    rrule: string,
    before: Pick<Schedule, 'startTime' | 'allDay' | 'timezone'>,
    after: Pick<Schedule, 'allDay' | 'timezone'>,
    { from, to }: { from: Date; to: Date },
): { rrule: string; start: Date; along: Along } {
    const start = seriesDay(before);
    const days = daysBetween(from, to);
    const { until, ...options } = wallClockRule(rrule, before.timezone);
    const { freq, byweekday, bymonthday, byyearday, byweekno } = options;
    // An UNTIL earlier in the day than the series starts leaves that day out.
    const wall = before.timezone ? wallClockDate(before.startTime, before.timezone) : before.startTime;
    const clock = wall.getTime() - start.getTime();
    const last = until && new Date(until.getTime() - clock);
    const opened = occurrenceDateToString(from);
    const isDate = ruleYields(rrule, before.startTime, before.timezone, [opened])(opened);

    const day = isDate ? monthDay(options, start) : undefined;
    if (day && days) {
        const months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth();
        const isNumber = typeof day === 'number';
        const newDay = isNumber ? to.getUTCDate() : countedWeekday(to, !!day.n && day.n < 0 && !months);
        const isBareYearly = freq === RRule.YEARLY && isNumber && !bymonthday;
        const bymonth = options.bymonth ?? (isBareYearly ? start.getUTCMonth() + 1 : null);
        const old = { ...options, bymonth, ...(isNumber && { bymonthday: day }) };
        const moved = {
            ...old,
            bymonth: bymonth && [bymonth].flat().map((month) => wrap(month - 1 + months, 12) + 1),
            bysetpos: null,
            ...(typeof newDay === 'number' ? { bymonthday: newDay } : { byweekday: newDay }),
        };
        const month = monthStart(firstFrom(ruleText(old), start, start), months);
        const first = firstFrom(ruleText(moved), month, month);
        if (moved.count) {
            // From a 31st, the months between now have a date too, and the date the user moved may come later.
            const endless = ruleText({ ...moved, count: null });
            moved.count = Math.max(moved.count, expandWallClock(endless, first, null, first, to).length);
        }
        const along = (date: Date) => dayIn(monthStart(date, months), newDay);
        if (!last) return { rrule: ruleText(moved), start: first, along };
        // The rule names one day a month, so its end need only say whether the last month is in.
        const isIn = firstFrom(ruleText(old), monthStart(last, 0)) <= last;
        return { rrule: endBefore(moved, monthStart(last, months + (isIn ? 1 : 0)), after), start: first, along };
    }

    const [named, ...others] = [byweekday ?? [], bymonthday ?? [], byyearday ?? [], byweekno ?? []].flat();
    const isWeekly = freq === RRule.WEEKLY;
    const turns = (isWeekly || freq === RRule.DAILY) && named instanceof Weekday && !others.length;
    const weeks = isWeekly ? days - (days % 7) : 0;
    // A date the rule doesn't give, such as an RDATE's, moves alone.
    const shift = !isDate ? 0 : turns || named === undefined ? days : weeks;
    const moved = turns ? { ...options, byweekday: new Weekday(wrap(named.weekday + shift, 7)) } : options;
    return {
        rrule: last ? endBefore(moved, daysAfter(last, shift + 1), after) : ruleText(moved),
        start: shift ? daysAfter(firstFrom(rrule, start, start), shift) : start,
        along: (date) => daysAfter(date, shift),
    };
}

// The one day a monthly or yearly rule names in a month, as its number or a counted weekday. A rule that names none
// repeats on its start's.
function monthDay(options: Partial<Options>, start: Date): number | Weekday | undefined {
    const { freq, bymonth, byweekday, bymonthday, byyearday, byweekno, bysetpos } = options;
    if ((freq !== RRule.MONTHLY && freq !== RRule.YEARLY) || byyearday || byweekno) return undefined;
    const [named = start.getUTCDate(), ...others] = [byweekday ?? [], bymonthday ?? []].flat();
    if (others.length) return undefined;
    if (typeof named === 'number') return named > 0 && !bysetpos ? named : undefined;
    if (!(named instanceof Weekday)) return undefined;
    const inOneMonth = freq === RRule.MONTHLY || [bymonth ?? []].flat().length === 1;
    // Outlook counts the weekday in a part of its own.
    const n = named.n ?? (inOneMonth && typeof bysetpos === 'number' ? bysetpos : undefined);
    return n && (freq === RRule.MONTHLY || bymonth) ? named.nth(n) : undefined;
}

// A date as its month's weekday, counted from the end when asked and while every month has that many.
function countedWeekday(date: Date, fromEnd: boolean): Weekday {
    const left = daysBetween(date, monthStart(date, 1));
    const n = fromEnd && left <= 28 ? -Math.ceil(left / 7) : nthWeekdayOfMonth(date.getUTCDate());
    return new Weekday((date.getUTCDay() + 6) % 7, n);
}

// The day `monthDay` names, in the month that starts at `month`. One the month lacks is a day of the next month, and
// never a date of the rule.
function dayIn(month: Date, day: number | Weekday): Date {
    if (typeof day === 'number') return daysAfter(month, day - 1);
    const { weekday, n = 1 } = day;
    const from = n < 0 ? monthStart(month, 1) : month;
    return daysAfter(from, wrap(weekday - from.getUTCDay() + 1, 7) + (n < 0 ? n : n - 1) * 7);
}

function wrap(n: number, round: number): number {
    return ((n % round) + round) % round;
}

export function daysBetween(from: Date, to: Date): number {
    return (to.getTime() - from.getTime()) / DAY_MS;
}

function monthStart(day: Date, later: number): Date {
    return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + later, 1));
}

// The UTC midnight some days after the day a wall-clock time falls on.
function daysAfter(wall: Date, days: number): Date {
    return new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + days));
}

// A timed series' UNTIL is an instant every client reads alike: the last second before `day` starts in its zone, else
// in UTC. Nothing repeats past the cap, and rrule can't read the year 10000 a last day in 9999 may reach.
function endBefore(options: Partial<Options>, day: Date, series: Pick<Schedule, 'allDay' | 'timezone'>): string {
    const start = !series.allDay && series.timezone ? fromWallClock(day, series.timezone) : day;
    const until = new Date(Math.min(start.getTime() - 1000, MAX_RECURRENCE_START));
    const text = ruleText({ ...options, until });
    // Beside an all-day DTSTART, RFC 5545 §3.3.10 makes the UNTIL a DATE, which strict clients require.
    return series.allDay ? text.replace(/(UNTIL=\d{8})T\d{6}Z/, '$1') : text;
}

function ruleText(options: Partial<Options>): string {
    return RRule.optionsToString(options).replace(/^RRULE:/, '');
}
