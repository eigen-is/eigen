// A stored series on the calendar side: the occurrences of one master in a window, where its edited dates go when the
// organizer moves it, how a rule and its start are made to fit each other, how a rule ends before a date, and how far
// an organizer's update may take a rule a guest shortened. The range reads, the event writes and the inbound
// invitation paths call it. The wall-clock arithmetic and the limits on a rule belong to the iCalendar layer.

// Deep import (not the @workspace/lib/calendar barrel) to keep React out of the API module graph.
import {
    firstRepeatDay,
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
import { MAX_DATES_IN_RANGE, MAX_RECURRENCE_START } from '../ical/recurrence-limits';
import {
    computeOccurrenceTimes,
    DAY_MS,
    expandWallClock,
    fromWallClock,
    laterInZone,
    ruleYields,
    seriesDay,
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

type SeriesStart = Pick<CalendarEvent, 'startTime' | 'allDay' | 'timezone'>;
type Schedule = SeriesStart & Pick<CalendarEvent, 'endTime' | 'rrule'>;

// How the user moved one date of a series: the day it was on, and the day it goes to.
type Move = { from: Date; to: Date };

function isStartMove(before: SeriesStart, after: SeriesStart): boolean {
    return (
        after.startTime.getTime() !== before.startTime.getTime() ||
        after.allDay !== before.allDay ||
        after.timezone !== before.timezone
    );
}

// A series moves when its start, all-day, zone, rule or length changes, and then its edited and cancelled dates go
// with it.
export function isSeriesMove(before: Schedule, after: Schedule): boolean {
    const length = (at: Schedule) => at.endTime.getTime() - at.startTime.getTime();
    return isStartMove(before, after) || after.rrule !== before.rrule || length(after) !== length(before);
}

// Where a move takes each edited or cancelled date, null for one that goes. `yielded` says which keys were dates of the
// old rule, and `picked` that the rule is a new one.
export function seriesMoves(
    before: Series,
    yielded: (key: string) => boolean,
    after: Schedule,
    move: Move,
    picked: boolean,
): { moves: Map<string, string | null>; patches: Map<string, EventPatch> } {
    const from = before.master;
    const inMonths = [from, after].every((at) => at.rrule && monthDay(RRule.parseString(at.rrule), seriesDay(at)));
    const months = monthsBetween(move.from, move.to);
    const days = (seriesDay(after).getTime() - seriesDay(from).getTime()) / DAY_MS;
    // The days a date may go to: any of its month so many months on, or the one so many days on.
    const targets = (key: string) => {
        const [first, end] = inMonths
            ? [monthStart(new Date(key), months), monthStart(new Date(key), months + 1)]
            : [daysAfter(new Date(key), days), daysAfter(new Date(key), days + 1)];
        const length = (end.getTime() - first.getTime()) / DAY_MS;
        return Array.from({ length }, (_, n) => occurrenceDateToString(daysAfter(first, n)));
    };
    const held = before.dates.flatMap((date) =>
        date.recurrenceDate ? [{ date, key: date.recurrenceDate, targets: targets(date.recurrenceDate) }] : [],
    );
    const ahead = held.flatMap(({ key, targets }) => [key, ...targets]);
    const yields = ruleYields(after.rrule, after.startTime, after.timezone, ahead);
    // A date of its own that a new rule keeps is not the place for an edit of a day it drops.
    const wasDate = picked ? ruleYields(from.rrule, from.startTime, from.timezone, ahead) : () => false;
    const staying = new Set(held.flatMap(({ key }) => (!yielded(key) || yields(key) ? [key] : [])));
    const moves = new Map<string, string | null>();
    const patches = new Map<string, EventPatch>();
    for (const { date, key, targets } of held) {
        if (!yielded(key)) continue;
        const free = (day: string) => yields(day) && !wasDate(day) && !staying.has(day);
        const to = staying.has(key) ? key : targets.find(free);
        moves.set(key, to ?? null);
        if (!to || date.status === 'cancelled') continue;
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

export function truncateRRule(rrule: string, cutDate: string, series: Pick<Schedule, 'allDay' | 'timezone'>): string {
    const options = RRule.parseString(rrule);
    delete options.count;
    return endBefore(options, new Date(cutDate), series);
}

// The start moves to the first day the rule names, since Eigen would hide a start other clients show, and an UNTIL
// takes the form its event needs.
export function settleRule<T extends Schedule>(event: T): T {
    const { rrule, startTime, endTime, allDay } = event;
    if (!rrule) return event;
    const zone = allDay ? null : event.timezone;
    const day = seriesDay(event);
    const first = firstDayOf(rrule, day);
    if (!first) return event;
    const days = (Date.parse(first) - day.getTime()) / DAY_MS;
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

// rrule refuses some rules only once it expands them, and such an event is kept without its repeats.
function firstDayOf(rrule: string, day: Date): string | undefined {
    try {
        return firstRepeatDay(rrule, occurrenceDateToString(day));
    } catch {
        return undefined;
    }
}

// A kept rule after the user moved one date of its series, and the day the series then starts. A rule that names one day
// a month goes along by months, because they differ in length, and any other by days. One that names several days keeps
// them, but for the whole weeks of a weekly one, and only its first date moves the start.
export function movedRule(
    rrule: string,
    before: SeriesStart,
    after: Pick<Schedule, 'allDay' | 'timezone'>,
    { from, to }: Move,
    isFirst: boolean,
): { rrule: string; start: Date } {
    const start = seriesDay(before);
    const days = (to.getTime() - from.getTime()) / DAY_MS;
    const { until, ...options } = wallClockRule(rrule, before.timezone);
    const { freq, interval } = options;
    // An UNTIL earlier in the day than the series starts leaves that day out.
    const wall = before.timezone ? wallClockDate(before.startTime, before.timezone) : before.startTime;
    const clock = wall.getTime() - start.getTime();
    const last = until && new Date(Math.min(until.getTime() - clock, MAX_RECURRENCE_START));
    const firstFrom = (day: Date, step?: number) =>
        new Date(firstRepeatDay(ruleText(options, after.allDay), occurrenceDateToString(day), step) ?? day);

    const day = monthDay(options, start);
    if (day && days) {
        if (typeof day === 'number' && !options.bymonthday) {
            options.bymonthday = day;
            if (freq === RRule.YEARLY) options.bymonth ??= start.getUTCMonth() + 1;
        }
        if (firstFrom(from).getTime() === from.getTime()) {
            const months = monthsBetween(from, to);
            const firstMonth = monthStart(firstFrom(start, interval), months);
            // The rule names one day a month, so its end need only say whether the last month is in.
            const end = last && monthStart(last, months + (firstFrom(monthStart(last, 0)) <= last ? 1 : 0));
            if (typeof day === 'number') options.bymonthday = to.getUTCDate();
            else options.byweekday = countedWeekday(to, !!day.n && day.n < 0 && !months);
            delete options.bysetpos;
            const inYear = (month: number) => monthStart(new Date(Date.UTC(2000, month - 1)), months).getUTCMonth() + 1;
            if (options.bymonth) options.bymonth = [options.bymonth].flat().map(inYear);
            const first = firstFrom(firstMonth, interval);
            if (options.count) {
                // From a 31st, the months between now have a date too, and the date the user moved may come later.
                const { count, ...endless } = options;
                const needed = expandWallClock(ruleText(endless, after.allDay), first, null, first, to).length;
                options.count = Math.max(count ?? 0, needed);
            }
            return { rrule: end ? endBefore(options, end, after) : ruleText(options, after.allDay), start: first };
        }
    }
    const { byweekday, bymonthday, byyearday, byweekno, bysetpos } = options;
    const [named, ...others] = [byweekday ?? [], bymonthday ?? [], byyearday ?? [], byweekno ?? []].flat();
    const turns = named instanceof Weekday && !named.n && !others.length && !bysetpos;
    const along = turns || named === undefined ? days : freq === RRule.WEEKLY ? days - (days % 7) : 0;
    if (turns) options.byweekday = new Weekday((((named.weekday + along) % 7) + 7) % 7);
    const moved = isFirst ? days : along;
    return {
        rrule: last ? endBefore(options, daysAfter(last, along + 1), after) : ruleText(options, after.allDay),
        start: moved ? firstFrom(daysAfter(start, moved), interval) : start,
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
    // Outlook counts the weekday in a part of its own.
    const n = named.n ?? (freq === RRule.MONTHLY && typeof bysetpos === 'number' ? bysetpos : undefined);
    return n && (freq === RRule.MONTHLY || bymonth) ? named.nth(n) : undefined;
}

// A date as its month's weekday, counted from the end when asked and while every month has that many.
function countedWeekday(date: Date, fromEnd: boolean): Weekday {
    const left = (monthStart(date, 1).getTime() - date.getTime()) / DAY_MS;
    const n = fromEnd && left <= 28 ? -Math.ceil(left / 7) : nthWeekdayOfMonth(date.getUTCDate());
    return new Weekday((date.getUTCDay() + 6) % 7, n);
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
    return ruleText({ ...options, until }, series.allDay);
}

// Beside an all-day DTSTART, RFC 5545 §3.3.10 makes the UNTIL a DATE, which strict clients require.
function ruleText(options: Partial<Options>, allDay: boolean): string {
    const text = new RRule(options).toString().replace(/^RRULE:/, '');
    return allDay ? text.replace(/(UNTIL=\d{8})T\d{6}Z/, '$1') : text;
}
