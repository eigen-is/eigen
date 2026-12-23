// A repeat rule as the Custom recurrence dialog's fields, read from the rule the event form holds and written back as
// one. It writes a rule exactly as the Repeat select writes its presets, so a custom pick that says what a preset says
// shows as that preset. A last day is written as a date, and the server makes it what the series needs. What the fields
// can't say, such as a list of month days, reads as the start's own day.

import {
    addDays,
    normalizeTimezone,
    nthWeekdayOfMonth,
    occurrenceDateToString,
    toLocalDateString,
    utcToLocal,
} from '@workspace/lib/calendar';
import type { Options } from 'rrule';
import { Frequency, RRule, Weekday } from 'rrule';

export const REPEAT_UNITS = ['day', 'week', 'month', 'year'] as const;

type RepeatUnit = (typeof REPEAT_UNITS)[number];

export type CustomRecurrence = {
    interval: number;
    unit: RepeatUnit;
    // 0 is Monday, as rrule numbers them.
    weekdays: number[];
    // The rule's own part, such as BYMONTHDAY=24 or BYDAY=+4TH.
    monthly: string;
    ends: 'never' | 'on' | 'after';
    // YYYY-MM-DD. Without one the end is the unit's default, and so is the count.
    until?: string;
    count?: number;
};

export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const POSITIONS = new Map([
    [1, 'first'],
    [2, 'second'],
    [3, 'third'],
    [4, 'fourth'],
    [5, 'fifth'],
    [-1, 'last'],
]);

const FREQUENCIES = {
    day: Frequency.DAILY,
    week: Frequency.WEEKLY,
    month: Frequency.MONTHLY,
    year: Frequency.YEARLY,
};

// As Google Calendar: what After and On start at.
export const DEFAULT_COUNTS: Record<RepeatUnit, number> = { day: 30, week: 13, month: 12, year: 5 };

export function defaultUntil(unit: RepeatUnit, startDate: Date): string {
    const count = DEFAULT_COUNTS[unit];
    const date = new Date(startDate);
    if (unit === 'day') date.setDate(date.getDate() + count);
    if (unit === 'week') date.setDate(date.getDate() + 7 * count);
    if (unit === 'month') date.setMonth(date.getMonth() + count);
    if (unit === 'year') date.setFullYear(date.getFullYear() + count);
    return toLocalDateString(date);
}

export function weekdayOf(date: Date): Weekday {
    return new Weekday((date.getDay() + 6) % 7);
}

// A saved rule comes back as the server's iCal reader prints it, with no "RRULE:" prefix, so a preset is written that
// way too and a saved rule finds its preset by plain comparison.
export function ruleString(options: Partial<Options>): string {
    return RRule.optionsToString(options).replace(/^RRULE:/, '');
}

export function readRecurrence(rrule: string | null, startDate: Date, timezone: string): CustomRecurrence {
    const options = parseRule(rrule);
    const unit = REPEAT_UNITS.find((unit) => FREQUENCIES[unit] === options.freq) ?? 'week';
    const weekdays = ruleWeekdays(options).map(({ weekday }) => weekday);
    const day = monthDay(options) ?? startDate.getDate();
    return {
        interval: options.interval ?? 1,
        unit,
        weekdays: unit === 'week' && weekdays.length > 0 ? weekdays.sort() : [weekdayOf(startDate).weekday],
        monthly: monthlyOption(day).value,
        ends: options.count ? 'after' : options.until ? 'on' : 'never',
        ...(options.count && { count: options.count }),
        ...(options.until && { until: lastDay(rrule, options.until, timezone) }),
    };
}

export function writeRecurrence(fields: CustomRecurrence, startDate: Date): string {
    const { interval, unit, weekdays, monthly, ends } = fields;
    const { until = defaultUntil(unit, startDate), count = DEFAULT_COUNTS[unit] } = fields;
    const rule = ruleString({
        freq: FREQUENCIES[unit],
        ...(interval > 1 && { interval }),
        ...(unit === 'week' && { byweekday: weekdays }),
        ...(unit === 'year' && { bymonth: startDate.getMonth() + 1, bymonthday: startDate.getDate() }),
    });
    return [
        rule,
        unit === 'month' && monthly,
        ends === 'after' && `COUNT=${count}`,
        ends === 'on' && `UNTIL=${until.replaceAll('-', '')}`,
    ]
        .filter(Boolean)
        .join(';');
}

// The days of the month a start can repeat on, and the rule's own when it names another one.
export function monthlyOptions(rrule: string | null, startDate: Date): { value: string; label: string }[] {
    const weekday = weekdayOf(startDate);
    const nth = nthWeekdayOfMonth(startDate.getDate());
    const isLast = addDays(startDate, 7).getMonth() !== startDate.getMonth();
    const options = [monthlyOption(startDate.getDate()), monthlyOption(weekday.nth(nth))];
    if (isLast && nth !== -1) options.push(monthlyOption(weekday.nth(-1)));
    const own = monthDay(parseRule(rrule));
    if (own && !options.some(({ value }) => value === monthlyOption(own).value)) options.push(monthlyOption(own));
    return options;
}

export function monthlyOption(day: number | Weekday): { value: string; label: string } {
    if (typeof day === 'number') return { value: `BYMONTHDAY=${day}`, label: `Monthly on day ${day}` };
    const position = day.n && POSITIONS.get(day.n);
    return { value: `BYDAY=${day}`, label: `Monthly on the ${position} ${DAY_NAMES[day.weekday]}` };
}

// A file's rule is untrusted input, and one rrule can't read opens the dialog as no rule does.
function parseRule(rrule: string | null): Partial<Options> {
    try {
        return RRule.parseString(rrule ?? '');
    } catch {
        return {};
    }
}

function ruleWeekdays({ byweekday }: Partial<Options>): Weekday[] {
    return [byweekday ?? []].flat().filter((day) => day instanceof Weekday);
}

// The one day a monthly rule names, if a choice can say it.
function monthDay(options: Partial<Options>): number | Weekday | undefined {
    if (options.freq !== Frequency.MONTHLY) return;
    const { bymonthday } = options;
    if (typeof bymonthday === 'number' && bymonthday > 0) return bymonthday;
    const [day, another] = ruleWeekdays(options);
    if (day?.n && POSITIONS.has(day.n) && !another) return day;
}

// A last day with a time in UTC is an instant, whose day is the one in the event's zone.
function lastDay(rrule: string | null, until: Date, timezone: string): string {
    const zone = normalizeTimezone(timezone);
    if (!zone || !/UNTIL=\d{8}T\d{6}Z/i.test(rrule ?? '')) return occurrenceDateToString(until);
    const { year, month, day } = utcToLocal(until, zone);
    return occurrenceDateToString(new Date(Date.UTC(year, month - 1, day)));
}
