// What a repeat rule may ask of an expansion. rrule walks a rule step by step and takes no step limit, so the cost
// follows what the rule states, and a short one can ask for a lot. An event whose rule is past these limits is kept
// without its repeats. The REST boundary and the iCalendar reader ask here before a row is stored, and the expansion
// takes its bounds from here.

import { LONGEST_REPEAT_GAP_YEARS, MAX_RECURRENCE_COUNT } from '@workspace/lib/constants/calendar';
import type { Options } from 'rrule';
import { RRule } from 'rrule';

const SUB_DAILY_FREQUENCIES = new Set<number>([RRule.HOURLY, RRule.MINUTELY, RRule.SECONDLY]);

// RFC 5545's busiest daily example fires 24 times a day. More is a sub-daily rule in daily words.
const MAX_TIMES_A_DAY = 24;
// rrule goes through a list for every day, month or year it steps over. The longest a person writes out is the days of a
// month.
const MAX_LIST_VALUES = 31;

export function isTooCostlyRrule(rrule: string): boolean {
    try {
        return isTooCostly(RRule.parseString(rrule));
    } catch {
        return false; // rrule never walks a rule it can't read, so it costs nothing
    }
}

function isTooCostly(options: Partial<Options>): boolean {
    const listed = (value: unknown) => (Array.isArray(value) ? value.length : 1);
    const { dtstart, bysetpos, bymonth, bymonthday, byyearday, byweekno, byweekday } = options;
    const lists = [bysetpos, bymonth, bymonthday, byyearday, byweekno, byweekday];
    return (
        // A DTSTART in the rule can bring a zone, with which rrule walks on to the year 9999.
        dtstart !== undefined ||
        !stepsAhead(options) ||
        lists.some((list) => listed(list) > MAX_LIST_VALUES) ||
        (options.freq !== undefined && SUB_DAILY_FREQUENCIES.has(options.freq)) ||
        listed(options.byhour) * listed(options.byminute) * listed(options.bysecond) > MAX_TIMES_A_DAY
    );
}

// rrule can walk for ever on an INTERVAL below 1, which steps back, or on 1.5 or Infinity, which steps to a NaN date.
export function stepsAhead({ interval = 1 }: Partial<Options>): boolean {
    return Number.isInteger(interval) && interval >= 1;
}

// The years a repeating event may start in. Nothing repeats past the last of them.
const MIN_RECURRENCE_START = Date.UTC(1900, 0, 1);
const LAST_YEAR = 2200;
export const MAX_RECURRENCE_START = Date.UTC(LAST_YEAR, 0, 1);

// Negated so an Invalid Date (NaN) also counts as out of range.
export function isOutOfRangeRecurrenceStart(startTime: Date): boolean {
    const t = startTime.getTime();
    return !(t >= MIN_RECURRENCE_START && t <= MAX_RECURRENCE_START);
}

export function inYear(date: Date, year: number): Date {
    const moved = new Date(date);
    moved.setUTCFullYear(year);
    return moved;
}

// A rule that never fires would show nothing, so its event is kept without it, and a rule rrule refuses counts the same.
// `dtstart` is in the wall clock the rule steps in.
export function isExpandableRrule(rrule: string, dtstart: Date): boolean {
    if (isOutOfRangeRecurrenceStart(dtstart)) return false;
    try {
        const options = RRule.parseString(rrule);
        if (isTooCostly(options) || !endsInReach(options, dtstart)) return false;
        const last = dtstart.getUTCFullYear() + LONGEST_REPEAT_GAP_YEARS * (options.interval ?? 1);
        const until = inYear(dtstart, Math.min(last, LAST_YEAR));
        return new RRule({ ...options, dtstart, count: null, until }, true).after(dtstart, true) !== null;
    } catch {
        return false;
    }
}

// A rule that stops after a number of times is counted from its first date on every read, so it has to get there in few
// steps. A month or a year is so long that 2200 comes first. rrule counts a negative number down for ever.
function endsInReach(options: Partial<Options>, dtstart: Date): boolean {
    if (!options.count) return true;
    if (options.count < 1 || options.count > MAX_RECURRENCE_COUNT) return false;
    if (options.freq !== RRule.DAILY && options.freq !== RRule.WEEKLY) return true;
    const days = (options.freq === RRule.DAILY ? 1 : 7) * (options.interval || 1);
    const end = dtstart.getTime() + MAX_RECURRENCE_COUNT * days * 24 * 60 * 60 * 1000;
    if (end >= MAX_RECURRENCE_START) return true;
    return new RRule({ ...options, dtstart, until: new Date(end) }, true).all().length === options.count;
}

// The most dates an edit works out of a rule, above the most a COUNT gives.
export const MAX_OCCURRENCES = 10000;

// The most dates one event gives a range read. The widest view has 42 days, so a short event needs 12
// dates a day to pass this.
export const MAX_DATES_IN_RANGE = 500;
