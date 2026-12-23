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
    wallClockRule,
} from '@workspace/lib/calendar';
import type { Options } from 'rrule';
import { Frequency, Weekday } from 'rrule';

export const REPEAT_UNITS = ['day', 'week', 'month', 'year'] as const;

type RepeatUnit = (typeof REPEAT_UNITS)[number];

export type CustomRecurrence = {
    interval: number;
    unit: RepeatUnit;
    // 0 is Monday, as rrule numbers them.
    weekdays: number[];
    // The rule's own part, such as BYMONTHDAY=24 or BYDAY=+4TH.
    monthly: string;
    // The same, such as BYMONTH=12;BYMONTHDAY=24.
    yearly: string;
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
    // A last weekday moved a week earlier counts from the end still.
    [-2, 'second to last'],
    [-3, 'third to last'],
    [-4, 'fourth to last'],
    [-5, 'fifth to last'],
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

export function yearlyOn(date: Date): string {
    return `BYMONTH=${date.getMonth() + 1};BYMONTHDAY=${date.getDate()}`;
}

export function readRecurrence(rrule: string | null, startDate: Date, timezone: string): CustomRecurrence {
    const options = parseRule(rrule, timezone);
    const unit = REPEAT_UNITS.find((unit) => FREQUENCIES[unit] === options.freq) ?? 'week';
    const weekdays = ruleWeekdays(options).map(({ weekday }) => weekday);
    const day = monthDay(options) ?? startDate.getDate();
    return {
        interval: options.interval ?? 1,
        unit,
        weekdays: unit === 'week' && weekdays.length > 0 ? weekdays.sort() : [weekdayOf(startDate).weekday],
        monthly: monthlyOption(day).value,
        yearly: yearDay(options) ?? yearlyOn(startDate),
        ends: options.count ? 'after' : options.until ? 'on' : 'never',
        ...(options.count && { count: options.count }),
        ...(options.until && { until: occurrenceDateToString(options.until) }),
    };
}

export function writeRecurrence(fields: Required<CustomRecurrence>): string {
    const { interval, unit, weekdays, monthly, yearly, ends, until, count } = fields;
    return [
        `FREQ=${Frequency[FREQUENCIES[unit]]}`,
        interval > 1 && `INTERVAL=${interval}`,
        // The dialog asks for a first day while none is picked.
        unit === 'week' && weekdays.length > 0 && `BYDAY=${weekdays.map((day) => new Weekday(day))}`,
        unit === 'month' && monthly,
        unit === 'year' && yearly,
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
function parseRule(rrule: string | null, timezone?: string): Partial<Options> {
    try {
        return wallClockRule(rrule ?? '', normalizeTimezone(timezone));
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

// The one day of the year a yearly rule names as a month and its day.
function yearDay({ freq, bymonth, bymonthday }: Partial<Options>): string | undefined {
    if (freq !== Frequency.YEARLY || typeof bymonth !== 'number') return;
    if (typeof bymonthday === 'number' && bymonthday > 0) return `BYMONTH=${bymonth};BYMONTHDAY=${bymonthday}`;
}
