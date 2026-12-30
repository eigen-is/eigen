// Pure calendar helpers the Calendar app, its cards and the API share: local days, time zones and an instant's wall
// time in one, how an event's time and recurrence read, the days a repeat rule names and ends on, the occurrences of a
// range read's events, and invitations.

import type { Options } from 'rrule';
import { RRule, Weekday } from 'rrule';
import { DEFAULT_CALENDAR_COLOR, LONGEST_REPEAT_GAP_YEARS } from '../../constants/calendar';
import type {
    Attendee,
    CalendarEventOccurrence,
    CalendarItem,
    CalendarPerson,
    EventInRange,
    SharedCalendar,
} from '../../types/calendar';
import { addressLocalPart, cleanAddress } from '../../validation';
import { dateFormatter, formatDayMonth, formatTime } from '../date';
import { WINDOWS_ZONES } from './windows-zones';

// The `max` of every `<input type="date">`: without it the year takes six digits, which Date can't parse.
export const MAX_LOCAL_DATE = '9999-12-31';

// The local day as YYYY-MM-DD, for `<input type="date">` and a view's URL; occurrenceDateToString gives the UTC day
// that wire values carry.
export function toLocalDateString(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

// Through the Date constructor, not milliseconds, so a DST day of 23 or 25 hours still steps one calendar day.
export function addDays(date: Date, days: number): Date {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function formatEventTime(event: CalendarEventOccurrence): string {
    if (event.allDay) return '';
    return formatTime(event.startTime);
}

// The grid lays events out with local Date getters, so every surface labeling a zone-less event must resolve it here
// too.
export function viewerTimeZone(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

// Intl knows no Windows zone name, and dropping one would expand an Outlook series in UTC, off by an hour after the
// next DST change. One spelling per zone leaves here, so a server's formatter cache stops at the zone count.
export function normalizeTimezone(timezone: string | null | undefined): string | null {
    if (!timezone) return null;
    try {
        return dateFormatter({ timeZone: WINDOWS_ZONES.get(timezone) ?? timezone }).resolvedOptions().timeZone;
    } catch {
        return null;
    }
}

type LocalComponents = { year: number; month: number; day: number; hour: number; minute: number; second: number };

export function utcToLocal(date: Date, tz: string): LocalComponents {
    const parts = dateFormatter({
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
    return {
        year: get('year'),
        month: get('month'),
        day: get('day'),
        hour: get('hour'),
        minute: get('minute'),
        second: get('second'),
    };
}

// rrule's own tzid handling is broken, so expansion runs in this wall-clock space instead.
export function wallClockDate(date: Date, tz: string): Date {
    const local = utcToLocal(date, tz);
    return new Date(Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second));
}

export function localToUtc(
    tz: string,
    year: number,
    month: number,
    day: number,
    hour: number,
    minute: number,
    second: number,
): Date {
    const targetMs = Date.UTC(year, month - 1, day, hour, minute, second);
    const offsetAt = (ms: number): number => {
        const local = utcToLocal(new Date(ms), tz);
        return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) - ms;
    };

    let resolved = targetMs - offsetAt(targetMs);
    if (resolved + offsetAt(resolved) !== targetMs) {
        // The first guess landed the other side of a transition: solve again with the offset in effect there.
        const corrected = targetMs - offsetAt(resolved);
        // A wall time the spring-forward gap skips resolves with the pre-transition offset — the later instant.
        if (corrected + offsetAt(corrected) !== targetMs) return new Date(Math.max(resolved, corrected));
        resolved = corrected;
    }

    // RFC 5545 resolves an ambiguous fall-back time to the earlier occurrence. The step back is the day's own shift,
    // because Lord Howe moves 30 minutes.
    const shift = offsetAt(resolved - 86400_000) - offsetAt(resolved + 86400_000);
    const earlier = resolved - shift;
    return new Date(shift > 0 && earlier + offsetAt(earlier) === targetMs ? earlier : resolved);
}

// fallbackTimeZone is explicit because the server's own zone is a lie, so mail written there passes 'UTC'.
export function formatEventWhen(
    start: Date,
    end: Date,
    allDay: boolean,
    timezone: string | null | undefined,
    fallbackTimeZone: string,
): string {
    // An all-day event stores midnight UTC and never converts, so it lands in the day bucket the grid uses.
    const tz = allDay ? 'UTC' : (normalizeTimezone(timezone) ?? fallbackTimeZone);
    const date = (d: Date) => formatDayMonth(d, { weekday: 'long', year: true, timeZone: tz });
    const dayKey = (d: Date) => dateFormatter({ timeZone: tz }).format(d);

    if (allDay) {
        // All-day endTime is exclusive, so the displayed end date is one day earlier than the stored one.
        const displayEnd = new Date(end.getTime() - 86400_000);
        if (dayKey(start) === dayKey(displayEnd)) return date(start);
        return `${date(start)} – ${date(displayEnd)}`;
    }

    if (dayKey(start) === dayKey(end)) {
        return `${date(start)} · ${formatTime(start, tz)} – ${formatTime(end, tz)}`;
    }
    const when = (d: Date) => `${date(d)}, ${formatTime(d, tz)}`;
    return `${when(start)} – ${when(end)}`;
}

export function getCalendarColor(
    event: CalendarEventOccurrence,
    calendars: readonly CalendarItem[],
    sharedCalendars?: readonly SharedCalendar[],
): string {
    if (event.data?.color) return event.data.color;
    const cal = calendars.find((c) => c.id === event.calendarId);
    if (cal) return cal.color;
    if (sharedCalendars) {
        const sc = sharedCalendars.find((s) => s.calendarId === event.calendarId);
        if (sc) return sc.color || sc.calendarColor;
    }
    return DEFAULT_CALENDAR_COLOR;
}

export function defaultCalendar(calendars: readonly CalendarItem[]): CalendarItem | undefined {
    return calendars.find((c) => c.isDefault) ?? calendars[0];
}

export function isFreeBusyEvent(event: CalendarEventOccurrence): boolean {
    return !event.id;
}

export function formatFreeBusyTitle(endTime: Date): string {
    return `Busy until ${formatTime(endTime)}`;
}

// A rule the index can't expand reads as none, so an edited date's link to its master counts too.
export function isSeriesOccurrence(event: { rrule: string | null; parentEventId: string | null }): boolean {
    return !!event.rrule || !!event.parentEventId;
}

// Every date of a range read's events as an occurrence, in order of start. Dates of one event share its guest list.
export function occurrencesOf(events: readonly EventInRange[]): CalendarEventOccurrence[] {
    return events
        .flatMap(({ dates, ...event }) => {
            const length = event.endTime.getTime() - event.startTime.getTime();
            return dates.map((date) => ({ ...event, ...date, endTime: new Date(date.startTime.getTime() + length) }));
        })
        .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
}

// The shared calendars the viewer may write to, which a picker offers and a drag may change.
export function writableShares(sharedCalendars: readonly SharedCalendar[]): SharedCalendar[] {
    return sharedCalendars.filter((sc) => sc.permission === 'write');
}

// Who a guest line is: a stamped line its stamp's person alone, never whoever holds its address now, and a line with
// no stamp its mailbox. A file may list one mailbox twice, so one key can name two lines.
export function guestKey(attendee: Attendee): string {
    return attendee.ref ?? cleanAddress(attendee.email);
}

export type GuestMatcher = (guest: Attendee) => boolean;

// Whether a guest line is this person's, by its guestKey. A list can hold thousands and folding a domain is slow, so
// only a line with their name before the @ gets there.
export function guestMatcher(who: CalendarPerson): GuestMatcher {
    const address = who.email && cleanAddress(who.email);
    const name = address && addressLocalPart(address);
    return (guest) => {
        if (guest.ref) return guest.ref === who.ref;
        const guestName = addressLocalPart(guest.email.trim()).toLowerCase();
        return !!address && guestName === name && guestKey(guest) === address;
    };
}

export function isAttendee(attendee: Attendee, who: CalendarPerson): boolean {
    return guestMatcher(who)(attendee);
}

export function getInviteStatus(event: CalendarEventOccurrence, me: CalendarPerson): 'pending' | 'declined' | null {
    if (!event.invitation) return null;
    const status = event.data?.attendees?.find(guestMatcher(me))?.status;
    return status === 'pending' || status === 'declined' ? status : null;
}

export function occurrenceDateToString(value: Date): string {
    const pad = (n: number, width: number) => String(n).padStart(width, '0');
    return `${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1, 2)}-${pad(value.getUTCDate(), 2)}`;
}

// RFC 5545 makes a UTC UNTIL beside a zoned start an instant, so it moves into the wall clock the rule steps in. A
// date-only or floating UNTIL names wall-clock time already, and rrule parses all three alike.
export function wallClockRule(rrule: string, tz: string | null): Partial<Options> {
    const options = RRule.parseString(rrule);
    if (tz && options.until && /UNTIL=\d{8}T\d{6}Z/i.test(rrule)) options.until = wallClockDate(options.until, tz);
    return options;
}

// A day's place in its month in words, counted from the end when negative.
export const POSITIONS: ReadonlyMap<number, string> = new Map([
    [1, 'first'],
    [2, 'second'],
    [3, 'third'],
    [4, 'fourth'],
    [5, 'fifth'],
    [-1, 'last'],
    [-2, 'second to last'],
    [-3, 'third to last'],
    [-4, 'fourth to last'],
    [-5, 'fifth to last'],
]);

// A number as rrule prints it: "2nd Tuesday", "2nd last Tuesday", or a month day's "2nd" and "2nd last".
const ORDINAL_IN_TEXT = /(\d+)(?:st|nd|rd|th)( last)?( [A-Z])?/g;

// The sets of days with a name of their own, 0 being Monday.
const DAY_GROUPS = new Map([
    ['0,1,2,3,4', 'weekday'],
    ['5,6', 'weekend day'],
    ['0,1,2,3,4,5,6', 'day'],
]);

// rrule's words leave BYSETPOS out, so a day it counts in a month becomes a counted weekday, a group a counted Monday to
// rename. Other counted days go, being wrong without their position, but a daily rule's position picks a time.
function sayablePositions(options: Partial<Options>): { options: Partial<Options>; group?: string } {
    const { freq, bymonth, byweekday, bymonthday, byyearday, byweekno, bysetpos } = options;
    if (!bysetpos || freq === RRule.DAILY) return { options };
    const dayless = { ...options, byweekday: null, bymonthday: null, byyearday: null, byweekno: null };
    const inOneMonth = freq === RRule.MONTHLY || (freq === RRule.YEARLY && typeof bymonth === 'number');
    if (!inOneMonth || bymonthday || byyearday || byweekno) return { options: dayless };
    const days = [byweekday ?? []].flat().filter((day) => day instanceof Weekday);
    const group = DAY_GROUPS.get(String(days.map(({ weekday }) => weekday).sort()));
    if (days.some(({ n }) => n) || (days.length !== 1 && !group)) return { options: dayless };
    const counted = group ? RRule.MO : days[0];
    return { options: { ...dayless, byweekday: [bysetpos].flat().map((n) => counted.nth(n)) }, group };
}

// A file's RRULE is untrusted input, so a rule rrule cannot read is printed verbatim rather than swallowed.
export function rruleToText(rrule: string | null | undefined, timezone: string | null | undefined): string | null {
    if (!rrule) return null;
    try {
        const { options, group } = sayablePositions(wallClockRule(rrule, normalizeTimezone(timezone)));
        const text = new RRule(options)
            .toText(undefined, undefined, (year, month, day) => `${day} ${month} ${year}`)
            .replace(ORDINAL_IN_TEXT, (_, digits: string, last = '', weekday = '') => {
                const n = Number(digits);
                const position = last ? POSITIONS.get(-n) : weekday && POSITIONS.get(n);
                return `${position || digits + ordinalSuffix(n) + last}${weekday}`;
            })
            .replaceAll('Monday', group ?? 'Monday')
            // rrule leaves out a word: "every 2 years December on the 24th", "every 2 weeks days", "every month on the last".
            .replace(/(\d years) (?=[A-Z])/, '$1 in ')
            .replace(/(\d weeks) days/, '$1 on every day')
            .replace(/last(?= until| for|$)/, 'last day');
        return text[0].toUpperCase() + text.slice(1);
    } catch {
        return rrule;
    }
}

// rrule picks these from a list that stops at the 31st, so a day of the year comes out as "131th".
function ordinalSuffix(n: number): string {
    if (n % 100 >= 11 && n % 100 <= 13) return 'th';
    if (n % 10 === 1) return 'st';
    if (n % 10 === 2) return 'nd';
    if (n % 10 === 3) return 'rd';
    return 'th';
}

// The first day a rule names on or after a day (YYYY-MM-DD), whatever its end, or undefined for a rule that names none,
// such as every 30 February. No week, month or year is skipped, whatever the interval.
export function firstRepeatDay(rrule: string, day: string): string | undefined {
    const dtstart = new Date(`${day}T00:00:00Z`);
    const until = new Date(dtstart);
    until.setUTCFullYear(until.getUTCFullYear() + LONGEST_REPEAT_GAP_YEARS);
    const options = { ...RRule.parseString(rrule), interval: 1, count: null };
    const first = new RRule({ ...options, dtstart, until }, true).after(dtstart, true);
    return first ? occurrenceDateToString(first) : undefined;
}

// Which of its month's weekdays a day of the month is, as a monthly rule's prefix. A fifth repeats as the last, since
// not every month has one.
export function nthWeekdayOfMonth(dayOfMonth: number): number {
    const week = Math.ceil(dayOfMonth / 7);
    return week === 5 ? -1 : week;
}
