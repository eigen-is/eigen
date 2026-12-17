// Pure calendar helpers the Calendar app, its cards and the API share: local days, time zones and an instant's wall
// time in one, how an event's time and recurrence read, and invitations. It also turns an edit of one occurrence into
// the change saved on the whole series, moves a series' rule with its start, and cuts a series at a date.

import type { Options } from 'rrule';
import { RRule, Weekday } from 'rrule';
import { DEFAULT_CALENDAR_COLOR } from '../../constants/calendar';
import type {
    Attendee,
    CalendarEventOccurrence,
    CalendarItem,
    CalendarPerson,
    RecurrenceScope,
    SharedCalendar,
} from '../../types/calendar';
import { RECURRENCE_SCOPES } from '../../types/calendar';
import { cleanAddress } from '../../validation';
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

// The grid lays events out with local Date getters, so every surface labelling a zone-less event must resolve it here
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

// An override carries no rule of its own, so only its link to the master says it belongs to a series.
export function isSeriesOccurrence(event: { rrule: string | null; parentEventId: string | null }): boolean {
    return !!event.rrule || !!event.parentEventId;
}

// An override has no rule of its own to cut, so nothing follows it that a split could take.
export function occurrenceScopes(event: {
    rrule: string | null;
    parentEventId: string | null;
}): readonly RecurrenceScope[] {
    if (!isSeriesOccurrence(event)) return [];
    return event.parentEventId ? ['this', 'all'] : RECURRENCE_SCOPES;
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

export function isAttendee(attendee: Attendee, who: CalendarPerson): boolean {
    const key = guestKey(attendee);
    return key === who.ref || (!!who.email && key === cleanAddress(who.email));
}

export function getInviteStatus(event: CalendarEventOccurrence, me: CalendarPerson): 'pending' | 'declined' | null {
    if (!event.invitation) return null;
    const status = event.data?.attendees?.find((attendee) => isAttendee(attendee, me))?.status;
    return status === 'pending' || status === 'declined' ? status : null;
}

export function occurrenceDateToString(value: Date): string {
    const pad = (n: number, width: number) => String(n).padStart(width, '0');
    return `${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1, 2)}-${pad(value.getUTCDate(), 2)}`;
}

// rrule spells ordinals by a lookup that stops at the 31st, so a day of the year comes out as "131th".
const ORDINAL_IN_TEXT = /(\d+)(?:st|nd|rd|th)/g;

function ordinalSuffix(n: number): string {
    if (n % 100 >= 11 && n % 100 <= 13) return 'th';
    if (n % 10 === 1) return 'st';
    if (n % 10 === 2) return 'nd';
    if (n % 10 === 3) return 'rd';
    return 'th';
}

// A file's RRULE is untrusted input, so a rule rrule cannot read is printed verbatim rather than swallowed. rrule
// prints UNTIL as its UTC date, but a timed one is an instant whose last day is the wall date in the event's zone.
export function rruleToText(rrule: string | null | undefined, timezone: string | null | undefined): string | null {
    if (!rrule) return null;
    try {
        const options = RRule.parseString(rrule);
        const tz = normalizeTimezone(timezone);
        if (options.until && tz && /UNTIL=\d{8}T\d{6}Z/i.test(rrule)) {
            const { year, month, day } = utcToLocal(options.until, tz);
            options.until = new Date(Date.UTC(year, month - 1, day));
        }
        const text = new RRule(options)
            .toText(undefined, undefined, (year, month, day) => `${day} ${month} ${year}`)
            .replace(ORDINAL_IN_TEXT, (_, digits: string) => `${digits}${ordinalSuffix(Number(digits))}`);
        return text[0].toUpperCase() + text.slice(1);
    } catch {
        return rrule;
    }
}

type SeriesEdit = {
    title: string;
    description: string | null;
    location: string | null;
    allDay: boolean;
    startTime: Date;
    endTime: Date;
};

type SeriesEditPatch = Partial<SeriesEdit>;

// "All events in series" is edited from one occurrence but saved on the master, so what the user changed travels
// as a delta: taking the dialog's own times would drop every occurrence before the one they opened.
export function seriesEditFromOccurrence(
    occurrence: SeriesEdit,
    master: Pick<SeriesEdit, 'startTime' | 'endTime'>,
    edited: SeriesEdit,
): SeriesEditPatch {
    const patch: SeriesEditPatch = {};
    if (edited.title !== occurrence.title) patch.title = edited.title;
    if (edited.description !== occurrence.description) patch.description = edited.description;
    if (edited.location !== occurrence.location) patch.location = edited.location;

    const startDelta = edited.startTime.getTime() - occurrence.startTime.getTime();
    const endDelta = edited.endTime.getTime() - occurrence.endTime.getTime();
    // A timed series turning all-day restates both bounds: midnight-UTC bounds mean nothing beside the old ones.
    const allDayChanged = edited.allDay !== occurrence.allDay;
    if (allDayChanged) patch.allDay = edited.allDay;
    if (startDelta !== 0 || allDayChanged) patch.startTime = new Date(master.startTime.getTime() + startDelta);
    if (endDelta !== 0 || allDayChanged) patch.endTime = new Date(master.endTime.getTime() + endDelta);
    return patch;
}

// A timed series' UNTIL is an instant every client reads alike: the last second before the cut day starts in its zone,
// else in UTC. Beside an all-day DTSTART, RFC 5545 §3.3.10 makes it the day before the cut as a DATE.
export function truncateRRule(
    rrule: string,
    cutDate: string,
    series: { timezone: string | null; allDay: boolean },
): string {
    const options = RRule.parseString(rrule);
    const day = new Date(`${cutDate}T00:00:00Z`);
    const tz = series.allDay ? null : series.timezone;
    const start = tz ? localToUtc(tz, day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), 0, 0, 0) : day;
    options.until = new Date(start.getTime() - 1000);
    delete options.count;
    return ruleText(options, series.allDay);
}

type SeriesStart = { startTime: Date; allDay: boolean; timezone: string | null };

// A rule names its days in the wall clock it expands in, and RRule skips a start the rule does not name. So a part
// naming one day of the start moves with it; a set of weekdays, such as Monday to Friday, stands on its own. An UNTIL
// moves as many days in that wall clock, so the series keeps its last date.
export function shiftRRuleDays(rrule: string, from: SeriesStart, to: SeriesStart): string {
    const fromDay = seriesDay(from);
    const toDay = seriesDay(to);
    const offset = Math.round((toDay.getTime() - fromDay.getTime()) / 86400_000);
    if (offset === 0) return rrule;

    const options = RRule.parseString(rrule);
    const weekdays = [options.byweekday ?? []].flat();
    if (weekdays.length === 1) {
        const day = weekdays[0];
        const { weekday, n } =
            day instanceof Weekday ? day : typeof day === 'number' ? new Weekday(day) : Weekday.fromStr(day);
        // A prefix counted from the end of the month still counts from there.
        const daysLeft =
            new Date(Date.UTC(toDay.getUTCFullYear(), toDay.getUTCMonth() + 1, 0)).getUTCDate() - toDay.getUTCDate();
        const nth = !n ? undefined : n < 0 ? -Math.ceil((daysLeft + 1) / 7) : nthWeekdayOfMonth(toDay.getUTCDate());
        options.byweekday = new Weekday((((weekday + offset) % 7) + 7) % 7, nth);
    }
    const monthDays = [options.bymonthday ?? []].flat();
    if (monthDays.length === 1 && monthDays[0] === fromDay.getUTCDate()) {
        options.bymonthday = toDay.getUTCDate();
        const months = [options.bymonth ?? []].flat();
        if (months.length === 1 && months[0] === fromDay.getUTCMonth() + 1) options.bymonth = toDay.getUTCMonth() + 1;
    }
    if (options.until) {
        const zone = !to.allDay && to.timezone && /UNTIL=\d{8}T\d{6}Z/i.test(rrule) ? to.timezone : 'UTC';
        options.until = laterInZone(options.until, zone, offset);
    }
    return ruleText(options, to.allDay);
}

// The same clock time some days on in a zone, so a clock change between the two leaves the time as it was.
export function laterInZone(instant: Date, tz: string, days: number): Date {
    const { year, month, day, hour, minute, second } = utcToLocal(instant, tz);
    return localToUtc(tz, year, month, day + days, hour, minute, second);
}

// Beside an all-day DTSTART, RFC 5545 §3.3.10 makes the UNTIL a DATE, which strict clients require.
function ruleText(options: Partial<Options>, allDay: boolean): string {
    const text = new RRule(options).toString().replace(/^RRULE:/, '');
    return allDay ? text.replace(/(UNTIL=\d{8})T\d{6}Z/, '$1') : text;
}

// The day the expander reads the rule in, as a UTC midnight so two of them subtract to whole days.
export function seriesDay({ startTime, allDay, timezone }: SeriesStart): Date {
    const { year, month, day } = utcToLocal(startTime, allDay || !timezone ? 'UTC' : timezone);
    return new Date(Date.UTC(year, month - 1, day));
}

// Which of its month's weekdays a day of the month is, as a monthly rule's prefix. A fifth repeats as the last, since
// not every month has one.
export function nthWeekdayOfMonth(dayOfMonth: number): number {
    const week = Math.ceil(dayOfMonth / 7);
    return week === 5 ? -1 : week;
}
