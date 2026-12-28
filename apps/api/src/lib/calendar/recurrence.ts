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

// How far a monthly or yearly rule may take a date from the day its series moved it to. A weekly one takes it nowhere
// else, or an edit would land in a week the rule skips.
const nearestDays = (rrule: string | null) => (/FREQ=(MONTHLY|YEARLY)/i.test(rrule ?? '') ? 14 : 0);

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

// Where the organizer's move of a series takes each edited and cancelled date by key, null for one that goes, and each
// edited date's new times. `yielded` says which keys were dates of the old rule, `moved` where the user's move alone
// puts the start, and `picked` that the rule is a new one.
export function seriesMoves(
    before: Series,
    yielded: (key: string) => boolean,
    after: Schedule,
    moved: SeriesStart,
    picked: boolean,
): { moves: Map<string, string | null>; patches: Map<string, EventPatch> } {
    const from = before.master;
    const near = nearestDays(after.rrule);
    // The first date of a monthly rule can be weeks past the moved start, and its other dates don't go as far.
    const days = (seriesDay(near ? moved : after).getTime() - seriesDay(from).getTime()) / DAY_MS;
    const later = (key: string, n: number) => occurrenceDateToString(new Date(Date.parse(key) + n * DAY_MS));
    const held = before.dates.flatMap((date) => (date.recurrenceDate ? [{ date, key: date.recurrenceDate }] : []));
    const keys = held.map(({ key }) => key);
    const ahead = keys.flatMap((key) => [key, later(key, days - near), later(key, days + near)]);
    const yields = ruleYields(after.rrule, after.startTime, after.timezone, ahead);
    // A date of its own that a new rule keeps is not the place for an edit of a day it drops.
    const wasDate = picked ? ruleYields(from.rrule, from.startTime, from.timezone, ahead) : () => false;
    const moving = held.filter(({ key }) => yielded(key));
    const dates = moving.map(({ date, key }) => {
        const aim = later(key, days);
        const nearby = Array.from({ length: near }, (_, n) => [later(aim, -n - 1), later(aim, n + 1)]).flat();
        const to = yields(key) ? key : [aim, ...nearby].find((day) => yields(day) && !wasDate(day));
        const off = to === key ? -1 : Math.abs(Date.parse(to ?? aim) - Date.parse(aim));
        return { date, key, to, off };
    });
    const moves = new Map<string, string | null>(moving.map(({ key }) => [key, null]));
    const taken = new Set(keys.filter((key) => !yielded(key)));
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

export function truncateRRule(rrule: string, cutDate: string, series: Pick<Schedule, 'allDay' | 'timezone'>): string {
    const options = RRule.parseString(rrule);
    delete options.count;
    return endBefore(options, new Date(cutDate), series);
}

// The start moves to the first day the rule names, since Eigen would hide a start other clients show, and an UNTIL
// takes the form its event needs. A `kept` rule skips the weeks it skipped before.
export function settleRule<T extends Schedule>(event: T, kept = false): T {
    const { rrule, startTime, endTime, allDay } = event;
    if (!rrule) return event;
    const zone = allDay ? null : event.timezone;
    const day = seriesDay(event);
    const first = firstDayOf(rrule, day, kept);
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
function firstDayOf(rrule: string, day: Date, kept: boolean): string | undefined {
    try {
        const { interval, byweekday } = RRule.parseString(rrule);
        const start = occurrenceDateToString(day);
        const first = firstRepeatDay(rrule, start, kept ? interval : 1);
        // A month's weekday counted again can fall before the moved start.
        const near = kept && first !== start && [byweekday ?? []].flat().length === 1 ? nearestDays(rrule) : 0;
        return near ? firstRepeatDay(rrule, occurrenceDateToString(daysAfter(day, -near))) : first;
    } catch {
        return undefined;
    }
}

// How many days a series goes along when the user moves one of its dates. A rule that names several days, or another
// one than that date's, keeps them, so its series stays, but for the whole weeks of a weekly one.
export function daysAlong(rrule: string, fromDay: Date, days: number): number {
    const { freq, byweekday, bymonthday } = RRule.parseString(rrule);
    const named = [byweekday ?? [], bymonthday ?? []].flat();
    const turns = [byweekday ?? []].flat().length === 1 || (named.length === 1 && named[0] === fromDay.getUTCDate());
    if (turns || named.length === 0) return days;
    return freq === RRule.WEEKLY ? days - (days % 7) : 0;
}

// RRule skips a start its rule doesn't name, so a part that names the start's one day moves with the date the user
// moved, and the last day moves as far as the series.
export function shiftRRuleDays(
    rrule: string,
    fromDay: Date,
    toDay: Date,
    before: SeriesStart,
    after: SeriesStart,
): string {
    const offset = (toDay.getTime() - fromDay.getTime()) / DAY_MS;
    const options = wallClockRule(rrule, before.timezone);
    if (offset === 0 && !(options.until && isStartMove(before, after))) return rrule;

    const weekdays = [options.byweekday ?? []].flat();
    let counted = false;
    if (offset && weekdays.length === 1) {
        const day = weekdays[0];
        const { weekday, n } =
            day instanceof Weekday ? day : typeof day === 'number' ? new Weekday(day) : Weekday.fromStr(day);
        // A prefix counted from the end of the month still counts from there, unless the date left that month.
        const fromEnd = !!n && n < 0 && toDay.getUTCMonth() === fromDay.getUTCMonth();
        const daysLeft =
            new Date(Date.UTC(toDay.getUTCFullYear(), toDay.getUTCMonth() + 1, 0)).getUTCDate() - toDay.getUTCDate();
        const nth = !n ? undefined : fromEnd ? -Math.ceil((daysLeft + 1) / 7) : nthWeekdayOfMonth(toDay.getUTCDate());
        options.byweekday = new Weekday((((weekday + offset) % 7) + 7) % 7, nth);
        counted = !!nth && options.freq === RRule.MONTHLY;
    }
    const monthDays = [options.bymonthday ?? []].flat();
    if (monthDays.length === 1 && monthDays[0] === fromDay.getUTCDate()) {
        options.bymonthday = toDay.getUTCDate();
        const months = [options.bymonth ?? []].flat();
        if (months.length === 1 && months[0] === fromDay.getUTCMonth() + 1) options.bymonth = toDay.getUTCMonth() + 1;
    }
    if (!options.until) return ruleText(options, after.allDay);
    // An UNTIL earlier in the day than the series starts leaves that day out.
    const wall = before.timezone ? wallClockDate(before.startTime, before.timezone) : before.startTime;
    const clock = wall.getTime() - seriesDay(before).getTime();
    const lastDay = new Date(options.until.getTime() - clock);
    if (!counted || lastDay.getTime() > MAX_RECURRENCE_START) {
        return endBefore(options, daysAfter(lastDay, daysAlong(rrule, fromDay, offset) + 1), after);
    }
    // How far a counted weekday moves differs by month, so the end follows the new rule's date in the last month. A
    // month without that date, such as a fifth Monday, still holds the end.
    const months =
        (toDay.getUTCFullYear() - fromDay.getUTCFullYear()) * 12 + toDay.getUTCMonth() - fromDay.getUTCMonth();
    const monthStart = (later: number) =>
        new Date(Date.UTC(lastDay.getUTCFullYear(), lastDay.getUTCMonth() + later, 1));
    const oldDate = firstRepeatDay(rrule, occurrenceDateToString(monthStart(0)));
    const newDate = firstRepeatDay(ruleText(options, after.allDay), occurrenceDateToString(monthStart(months)));
    const isKept = !!oldDate && Date.parse(oldDate) <= lastDay.getTime();
    const nextMonth = monthStart(months + 1);
    const inMonth = newDate && new Date(newDate) < nextMonth;
    return endBefore(options, inMonth ? daysAfter(new Date(newDate), isKept ? 1 : 0) : nextMonth, after);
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
