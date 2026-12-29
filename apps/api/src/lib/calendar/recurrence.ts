// A stored series on the calendar side: the occurrences of one master in a window, where its edited dates go when the
// organizer moves it, how a rule and its start are made to fit each other, how a rule ends before a date, and how far
// an organizer's update may take a rule a guest shortened. The range reads, the event writes and the inbound
// invitation paths call it. The wall-clock arithmetic and the limits on a rule belong to the iCalendar layer.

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
import type { EventPatch } from '../ical/ical-component';
import type { ParsedEvent } from '../ical/ical-parse';
import { isExpandableRrule, MAX_DATES_IN_RANGE, MAX_RECURRENCE_START } from '../ical/recurrence-limits';
import {
    computeOccurrenceTimes,
    DAY_MS,
    expandWallClock,
    fromWallClock,
    laterInZone,
    ruleYields,
    seriesDay,
    startNear,
} from '../ical/wall-clock';
import { validateEventInput } from './event-input';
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

type SeriesStart = Pick<CalendarEvent, 'startTime' | 'allDay' | 'timezone'>;
type Schedule = SeriesStart & Pick<CalendarEvent, 'endTime' | 'rrule'>;

// How the user moved one date of a series: the day it was on, and the day it goes to.
type Move = { from: Date; to: Date };

// How far the other dates go along: `months` when the rule names one day a month, else null, and then `days`.
type Along = { months: number | null; days: number };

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

// Where a move takes each edited or cancelled date, null for one that goes. `yielded` says which keys the old rule gave,
// `goal` where a rule the user picked puts the opened date, and `shown` the day that date was on.
export function seriesMoves(
    before: Series,
    yielded: (key: string) => boolean,
    after: Schedule,
    { move, along, picked }: { move: Move; along: Along; picked?: { goal: Date; shown: Date } },
): { moves: Map<string, string | null>; patches: Map<string, EventPatch> } {
    const from = before.master;
    const days = picked ? daysBetween(move.from, picked.goal) : along.days;
    const months = picked && along.months !== null ? monthsBetween(move.from, picked.goal) : along.months;
    const day = after.rrule && months !== null && monthDay(RRule.parseString(after.rrule), seriesDay(after));
    const placeOf = (key: string) => {
        const old = new Date(key);
        const place = day ? dayIn(monthStart(old, months ?? 0), day) : daysAfter(old, days);
        return occurrenceDateToString(place);
    };
    const held = before.dates.flatMap((date) =>
        date.recurrenceDate ? [{ date, key: date.recurrenceDate, place: placeOf(date.recurrenceDate) }] : [],
    );
    const opened = occurrenceDateToString(move.from);
    const goal = placeOf(opened);
    const ahead = [goal, ...held.flatMap(({ key, place }) => [key, place])];
    const yields = ruleYields(after.rrule, after.startTime, after.timezone, ahead);
    // A date of its own that a new rule keeps is not the place for an edit of a day it drops.
    const wasDate = picked ? ruleYields(from.rrule, from.startTime, from.timezone, ahead) : () => false;

    const places = new Map<string, string>();
    const taken = new Set<string>();
    const claim = (key: string, place: string) => {
        if (places.has(key) || taken.has(place)) return;
        places.set(key, place);
        taken.add(place);
    };
    const edited = new Set(held.flatMap(({ date, key }) => (date.status === 'cancelled' ? [] : [key])));
    const stays = (key: string) => !yielded(key) || (picked && yields(key));

    // One day holds one edited date, and a cancelled one gives way. The opened date leaves another's day to it and keeps
    // its own key, under which it still shows where the user put it.
    const isFree = !(edited.has(goal) && stays(goal));
    if (yielded(opened) && yields(goal) && (isFree || edited.has(opened))) claim(opened, isFree ? goal : opened);
    for (const group of [held.filter(({ key }) => edited.has(key)), held]) {
        for (const { key } of group) if (stays(key)) claim(key, key);
        for (const { key, place } of group) if (yields(place) && !wasDate(place)) claim(key, place);
    }

    const moves = new Map<string, string | null>();
    const patches = new Map<string, EventPatch>();
    for (const { date, key } of held) {
        const to = places.get(key) ?? null;
        if (to && !yielded(key)) continue;
        moves.set(key, to);
        if (!to || date.status === 'cancelled') continue;
        // The opened date may have been moved by hand before, so its own time goes from the day it was on.
        const was = picked && key === opened && to !== key ? picked.shown : new Date(key);
        const atSlot = date.startTime.getTime() === computeOccurrenceTimes(from, key).startTime.getTime();
        const startTime = atSlot
            ? computeOccurrenceTimes(after, to).startTime
            : laterInZone(date.startTime, date.timezone ?? 'UTC', daysBetween(was, new Date(to)));
        const length = lengthOf(date) === lengthOf(from) ? lengthOf(after) : lengthOf(date);
        const endTime = new Date(startTime.getTime() + length);
        validateEventInput({ startTime, endTime });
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

export function truncateRRule(rrule: string, cutDate: string, series: Pick<Schedule, 'allDay' | 'timezone'>): string {
    const options = RRule.parseString(rrule);
    delete options.count;
    return endBefore(options, new Date(cutDate), series);
}

// The start moves to the first day the rule names, since Eigen would hide a start other clients show, and an UNTIL
// takes the form its event needs. An interval counts from `counted`, a date the rule then keeps.
export function settleRule<T extends Schedule>(event: T, counted?: Date): T {
    const { rrule, startTime, endTime, allDay } = event;
    if (!rrule) return event;
    const zone = allDay ? null : event.timezone;
    const day = seriesDay(event);
    const days = daysBetween(day, firstFrom(rrule, counted && counted < day ? counted : day, counted));
    const start = days ? laterInZone(startTime, zone ?? 'UTC', days) : startTime;
    const end = new Date(start.getTime() + endTime.getTime() - startTime.getTime());

    const options = RRule.parseString(rrule);
    const isDate = !/UNTIL=\d{8}T/i.test(rrule);
    const settled = options.until && isDate !== allDay ? endBefore(options, daysAfter(options.until, 1), event) : rrule;
    const { until } = wallClockRule(settled, zone);
    // A rule that yields no date would leave the event on no day at all.
    if (until && until < (zone ? wallClockDate(start, zone) : start)) {
        throw new ApiError(400, "The event can't stop repeating before it starts");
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

// A kept rule after the user moved one date of its series, the day it then starts, and how far its dates go along.
export function movedRule(
    rrule: string,
    before: SeriesStart,
    after: Pick<Schedule, 'allDay' | 'timezone'>,
    { from, to }: Move,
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
        const months = monthsBetween(from, to);
        const isNumber = typeof day === 'number';
        const inYear = freq === RRule.YEARLY && isNumber && !bymonthday ? start.getUTCMonth() + 1 : null;
        const bymonth = options.bymonth ?? inYear;
        const old = { ...options, bymonth, ...(isNumber && { bymonthday: day }) };
        const moved = {
            ...old,
            bymonth: bymonth && [bymonth].flat().map((month) => wrap(month - 1 + months, 12) + 1),
            bysetpos: null,
            ...(isNumber
                ? { bymonthday: to.getUTCDate() }
                : { byweekday: countedWeekday(to, !!day.n && day.n < 0 && !months) }),
        };
        const month = monthStart(firstFrom(ruleText(old), start, start), months);
        const first = firstFrom(ruleText(moved), month, month);
        if (moved.count) {
            // From a 31st, the months between now have a date too, and the date the user moved may come later.
            const endless = ruleText({ ...moved, count: null });
            moved.count = Math.max(moved.count, expandWallClock(endless, first, null, first, to).length);
        }
        const along = { months, days };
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
    const along = !isDate ? 0 : turns || named === undefined ? days : weeks;
    const moved = turns ? { ...options, byweekday: new Weekday(wrap(named.weekday + along, 7)) } : options;
    return {
        rrule: last ? endBefore(moved, daysAfter(last, along + 1), after) : ruleText(moved),
        start: along ? daysAfter(firstFrom(rrule, start, start), along) : start,
        along: { months: day ? 0 : null, days: along },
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

function daysBetween(from: Date, to: Date): number {
    return (to.getTime() - from.getTime()) / DAY_MS;
}

function monthsBetween(from: Date, to: Date): number {
    return (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth();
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
