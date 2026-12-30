// A repeat rule as the Custom recurrence dialog's fields, read from the rule the event form holds and written back as
// one. The days of a rule are carried as its own text, so a new interval or end keeps them, whatever another app wrote.
// It also makes the rules a start date offers, for the dialog and the Repeat select's presets alike, so the same pick
// in both is the same rule. A last day is written as a date, and the server makes it what the series needs.

import {
    addDays,
    normalizeTimezone,
    nthWeekdayOfMonth,
    occurrenceDateToString,
    rruleToText,
    toLocalDateString,
    wallClockRule,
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
    // What each unit repeats on: a rule without its interval and end, such as FREQ=MONTHLY;BYDAY=+4TH.
    rules: Record<RepeatUnit, string>;
    ends: 'never' | 'on' | 'after';
    // YYYY-MM-DD. Without one the end is the unit's default, and so is the count.
    until?: string;
    count?: number;
};

export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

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

function weekdayOf(date: Date): Weekday {
    return new Weekday((date.getDay() + 6) % 7);
}

export function readRecurrence(rrule: string | null, startDate: Date, timezone: string): CustomRecurrence {
    const rule = rrule ?? '';
    const read = parseRule(rule, timezone);
    const own = REPEAT_UNITS.find((unit) => FREQUENCIES[unit] === read.freq);
    // The dialog has no field for a frequency such as hourly, so nothing of that rule fits.
    const options = own ? read : {};
    const unit = own ?? 'week';
    const weekdays = [options.byweekday ?? []].flat().filter((day) => day instanceof Weekday);
    const startDay = weekdayOf(startDate);
    const { day, week, month, year } = startRules(startDate);
    const rules = { day: day[0], week: week[0], month: month[0], year: year[0] };
    return {
        interval: options.interval ?? 1,
        unit,
        weekdays: (unit === 'week' && weekdays.length > 0 ? weekdays : [startDay]).map(({ weekday }) => weekday).sort(),
        rules: own ? { ...rules, [own]: withoutParts(rule, /^(INTERVAL|COUNT|UNTIL)=/) } : rules,
        ends: options.count ? 'after' : options.until ? 'on' : 'never',
        ...(options.count && { count: options.count }),
        ...(options.until && { until: occurrenceDateToString(options.until) }),
    };
}

export function writeRecurrence({ interval, unit, rules, ends, until, count }: Required<CustomRecurrence>): string {
    return [
        rules[unit],
        interval > 1 && `INTERVAL=${interval}`,
        ends === 'after' && `COUNT=${count}`,
        ends === 'on' && `UNTIL=${until.replaceAll('-', '')}`,
    ]
        .filter(Boolean)
        .join(';');
}

// The weekly rule on other weekdays than it opened with. A BYSETPOS counted among the old ones, so it goes with them.
export function weeklyRule({ weekdays, rules }: CustomRecurrence, picked: readonly number[]): string {
    if (String(picked) === String(weekdays)) return rules.week;
    const kept = withoutParts(rules.week, /^(BYDAY|BYSETPOS)=/);
    // The dialog asks for a first day while none is picked.
    return picked.length > 0 ? `${kept};BYDAY=${picked.map((day) => new Weekday(day))}` : kept;
}

type RepeatChoice = { value: string; label: string };

// What a unit can repeat on: the choices of the start, and the rule the dialog opened with when it says another one.
export function repeatChoices(unit: RepeatUnit, opened: CustomRecurrence, startDate: Date): RepeatChoice[] {
    const own = opened.rules[unit];
    const choices = startRules(startDate)[unit].map(repeatChoice);
    // A rule that names no day repeats on the day of its start.
    const { label } = own.includes('BY') ? repeatChoice(own) : choices[0];
    const same = choices.findIndex((choice) => choice.label === label);
    return same === -1 ? [...choices, { value: own, label }] : choices.with(same, { value: own, label });
}

// A rule without interval and end in the select's words: "Monthly on day 24", "Annually on 24 December".
export function repeatChoice(value: string): RepeatChoice {
    const label = rruleToText(value, null)
        .replace(/^Every week on/, 'Weekly on')
        .replace(/^Every month on the (\d+)(?:st|nd|rd|th)$/, 'Monthly on day $1')
        .replace(/^Every month/, 'Monthly')
        .replace(/^Every year/, 'Annually');
    if (!value.includes('FREQ=YEARLY')) return { value, label };
    // What is left of "Every" names a month, or several, which stay as they are.
    const ofOneMonth = label
        .replace(/^Every (\w+) on the (\d+)(?:st|nd|rd|th)$/, 'Annually on $2 $1')
        .replace(/^Every (\w+)( on .+)?$/, 'Annually$2 in $1');
    return { value, label: ofOneMonth };
}

// The rules a start can repeat on, each unit's default first and a month's counted weekday second.
export function startRules(date: Date): Record<RepeatUnit, string[]> {
    const weekday = weekdayOf(date);
    const nth = nthWeekdayOfMonth(date.getDate());
    const isLast = addDays(date, 7).getMonth() !== date.getMonth();
    const places = isLast && nth !== -1 ? [nth, -1] : [nth];
    return {
        day: ['FREQ=DAILY'],
        week: [`FREQ=WEEKLY;BYDAY=${weekday}`],
        month: [
            `FREQ=MONTHLY;BYMONTHDAY=${date.getDate()}`,
            ...places.map((place) => `FREQ=MONTHLY;BYDAY=${weekday.nth(place)}`),
        ],
        year: [`FREQ=YEARLY;BYMONTH=${date.getMonth() + 1};BYMONTHDAY=${date.getDate()}`],
    };
}

// A file's rule is untrusted input, and one rrule can't read opens the dialog as no rule does.
function parseRule(rrule: string, timezone: string): Partial<Options> {
    try {
        return new RRule(wallClockRule(rrule, normalizeTimezone(timezone))).origOptions;
    } catch {
        return {};
    }
}

function withoutParts(rule: string, names: RegExp): string {
    return rule
        .split(';')
        .filter((part) => !names.test(part))
        .join(';');
}
