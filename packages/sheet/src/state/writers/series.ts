// The series a drag of the fill handle continues, one lane at a time, as Excel's does: along a lane, neighbouring
// source cells of one kind count on past the source, numbers by an even step at their own decimals or else along
// their trend, dates by days or by months, times by their step, a text by the number it ends or starts with, and
// weekday and month names by their list in the case they are written. A lone number repeats, and a lone date, time,
// numbered text or name counts by one. The fill calls in; a formula, a rich text, a link and anything else repeat as
// the fill copies them.

import { dateSerial, daysInMonth, serialDate } from '@workspace/formula/text';
import type { CellContent } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../engine/book/handle';

type Cell = readonly [row: number, column: number];

// What a source cell's place holds on the tile `round` past the source, the first being 0.
type Continued = (round: number) => CellContent;

// A source cell that counts: its kind, which only cells of the same kind share a series with, the number it stands
// at, and what it holds at another.
type Counter = { kind: string; at: number; held: (at: number) => CellContent };

// Short names before long ones, so "May" alone counts as a short month.
const NAMES = [
    ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    [
        'January',
        'February',
        'March',
        'April',
        'May',
        'June',
        'July',
        'August',
        'September',
        'October',
        'November',
        'December',
    ],
];
// A JavaScript number holds every whole number of up to 15 digits exactly, and Excel holds a number to 15 digits.
const MOST_DIGITS = 15;
// The most decimal places toFixed writes; a source finer than that goes on along its trend.
const MOST_PLACES = 100;
const SECOND = 1 / 86_400;

// The series of each source cell of a lane, `cells` in the sheet's order, or null where the cell repeats. A fill up or
// left reads the lane from its far end, so a series counts away from the source either way.
export function laneSeries(sheet: Sheet, cells: readonly Cell[], backward: boolean): (Continued | null)[] {
    const outward = backward ? [...cells].reverse() : cells;
    const read = outward.map(([row, column]) => readings(sheet, row, column));
    // A cell that reads as several kinds, as "May" does, takes the kind of a cell beside it where one shares it.
    const counters = read.map(
        (options, at) =>
            options.find(({ kind }) => [read[at - 1], read[at + 1]].some((near) => near?.[0]?.kind === kind)) ??
            options[0] ??
            null,
    );
    const series: (Continued | null)[] = [];
    for (let start = 0; start < counters.length; ) {
        const run: Counter[] = [];
        for (let at = start; at < counters.length; at += 1) {
            const next = counters[at];
            if (!next || (run.length > 0 && next.kind !== run[0].kind)) break;
            run.push(next);
        }
        if (run.length === 0) {
            series.push(null);
            start += 1;
            continue;
        }
        const step = counting(run, backward ? -1 : 1);
        for (const [index, { held }] of run.entries()) {
            series.push(step && ((round) => held(step(round * run.length + index))));
        }
        start += run.length;
    }
    return backward ? series.reverse() : series;
}

// The ways a cell counts, the first the one it takes alone, or none where it repeats.
function readings(sheet: Sheet, row: number, column: number): Counter[] {
    const held = sheet.content(row, column);
    if (!held || held.f !== undefined || held.e || held.s || held.link) return [];
    const { v } = held;
    if (typeof v === 'number') {
        const kind = sheet.date(row, column) === null ? 'number' : 'date';
        return [{ kind, at: v, held: (at) => ({ ...held, v: at }) }];
    }
    if (typeof v !== 'string') return [];
    const lower = v.toLowerCase();
    const named = [...NAMES.entries()].flatMap(([list, names]): Counter[] => {
        const at = names.findIndex((name) => name.toLowerCase() === lower);
        if (at < 0) return [];
        const cased = (name: string) =>
            v === v.toUpperCase() ? name.toUpperCase() : v === lower ? name.toLowerCase() : name;
        const nameAt = (place: number) => names[((place % names.length) + names.length) % names.length];
        return [{ kind: `name ${list}`, at, held: (place) => ({ ...held, v: cased(nameAt(place)) }) }];
    });
    if (named.length > 0) return named;
    // The number a text ends with, else the one it starts with, as Excel counts "Item 1" and "1 apple".
    const match = /^(.*?)(\d+)$/s.exec(v) ?? /^()(\d+)(\D.*)$/s.exec(v);
    if (!match || match[2].length > MOST_DIGITS) return [];
    const [, before, digits, after = ''] = match;
    const ordinal = /^(st|nd|rd|th)$/i.test(after);
    const width = digits.startsWith('0') ? digits.length : 0;
    const suffix = (size: number) => {
        if (!ordinal) return after;
        const tens = size % 100;
        const english = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][size % 10] ?? 'th');
        return after === after.toUpperCase() ? english.toUpperCase() : english;
    };
    return [
        {
            kind: JSON.stringify(['text', before, ordinal || after]),
            at: Number(digits),
            // A count below zero loses its sign, as in Excel, where "Item 1" filled up reads "Item 0", "Item 1".
            held: (at) => {
                const size = Math.abs(at);
                return { ...held, v: `${before}${String(size).padStart(width, '0')}${suffix(size)}` };
            },
        },
    ];
}

// The number `nth` steps past the run's last cell stands at, or null where the run repeats. A run read from the far
// end of a fill up or left goes the way of `direction`, -1.
function counting(run: readonly Counter[], direction: number): ((nth: number) => number) | null {
    const values = run.map(({ at }) => at);
    const { kind } = run[0];
    const [first, last] = [values[0], values[values.length - 1]];
    const significant = (at: number) => Number(at.toPrecision(MOST_DIGITS));
    if (values.length === 1) {
        if (kind === 'number') return null;
        // A time alone goes on by an hour; a date, with a time or not, by a day.
        const step = kind === 'date' && last >= 0 && last < 1 ? direction / 24 : direction;
        return (nth) => significant(last + step * (nth + 1));
    }
    if (kind === 'date') {
        // Months count from the first date in the sheet's order, whose day they hold, so up mirrors down.
        const ordered = direction < 0 ? [...values].reverse() : values;
        const months = monthStep(ordered);
        if (months !== null) {
            return (nth) => addMonths(ordered[0], months * (direction < 0 ? -1 - nth : values.length + nth));
        }
    }
    // A source stepped evenly at the decimals of its own text goes on at those decimals, so 0.95, 0.9 holds 0.6
    // where float arithmetic gives 0.6000000000000005, and 1e-9, 2e-9 holds 3e-9.
    const step = (last - first) / (values.length - 1);
    const places = Math.max(
        ...values.map((value) => {
            const [digits, exponent = '0'] = String(value).split('e');
            return Math.max(0, (digits.split('.')[1]?.length ?? 0) - Number(exponent));
        }),
    );
    // Adding zero turns the negative zero that -0.0 reads as, which a stored cell may not hold, into zero.
    const fixed = (at: number) => Number(at.toFixed(places)) + 0;
    if (
        places <= MOST_PLACES &&
        values.every((value, at) => at === 0 || fixed(value - values[at - 1]) === fixed(step))
    ) {
        return (nth) => fixed(first + step * (values.length + nth));
    }
    if (kind !== 'number' && kind !== 'date') return null;
    // The least-squares line through the values, as Excel's fill handle draws it, held to 15 digits as Excel holds it.
    const meanX = (values.length - 1) / 2;
    const meanY = values.reduce((sum, value) => sum + value, 0) / values.length;
    let covariance = 0;
    let variance = 0;
    for (const [x, y] of values.entries()) {
        covariance += (x - meanX) * (y - meanY);
        variance += (x - meanX) ** 2;
    }
    const slope = covariance / variance;
    return (nth) => significant(meanY + slope * (values.length + nth - meanX));
}

// How many months apart dates lie when each is the first moved on by that many, its day held to the month's end.
function monthStep(serials: readonly number[]): number | null {
    const [first, second] = serials.map((serial) => serialDate(Math.floor(serial)));
    const months = (second.year - first.year) * 12 + second.month - first.month;
    if (months === 0) return null;
    const even = serials.every((serial, at) => Math.abs(addMonths(serials[0], months * at) - serial) < SECOND);
    return even ? months : null;
}

function addMonths(serial: number, months: number): number {
    const whole = Math.floor(serial);
    const { year, month, day } = serialDate(whole);
    const moved = serialDate(dateSerial(year, month + months, 1));
    return dateSerial(moved.year, moved.month, Math.min(day, daysInMonth(moved.year, moved.month))) + serial - whole;
}
