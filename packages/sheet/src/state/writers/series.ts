// The series a drag of the fill handle continues, one lane at a time, as Excel's does: along a lane, neighbouring
// source cells of one kind count on past the source, numbers along their trend, dates by days or by months, times by
// their step, a text by the number it ends or starts with, and weekday and month names by their list in the case they
// are written. A lone number repeats, and a lone date, time, numbered text or name counts by one. The fill calls in;
// a formula, a rich text, a link and anything else repeat as the fill copies them.

import { dateSerial, daysInMonth, serialDate } from '@workspace/formula/text';
import type { CellContent } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../engine/book/handle';

type Cell = readonly [row: number, column: number];

// What a source cell's place holds on the tile `round` past the source, the first being 0.
export type Continued = (round: number) => CellContent;

// A source cell that counts: its kind, which only cells of the same kind share a series with, the number it stands
// at, and what it holds at another.
type Counter = { kind: string; at: number; held: (at: number) => CellContent };

// Short names before long ones, so "May" counts as a short month.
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
// A JavaScript number holds every whole number of up to 15 digits exactly.
const MOST_DIGITS = 15;
const SECOND = 1 / 86_400;

// The series of each source cell of a lane, `cells` in the sheet's order, or null where the cell repeats. A fill up or
// left reads the lane from its far end, so a series counts away from the source either way.
export function laneSeries(sheet: Sheet, cells: readonly Cell[], backward: boolean): (Continued | null)[] {
    const outward = backward ? [...cells].reverse() : cells;
    const counters = outward.map(([row, column]) => counter(sheet, row, column));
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

function counter(sheet: Sheet, row: number, column: number): Counter | null {
    const held = sheet.content(row, column);
    if (!held || held.f !== undefined || held.e || held.s || held.link) return null;
    const { v } = held;
    if (typeof v === 'number') {
        const kind = sheet.date(row, column) === null ? 'number' : 'date';
        return { kind, at: v, held: (at) => ({ ...held, v: at }) };
    }
    if (typeof v !== 'string') return null;
    const lower = v.toLowerCase();
    for (const [list, names] of NAMES.entries()) {
        const at = names.findIndex((name) => name.toLowerCase() === lower);
        if (at < 0) continue;
        const cased = (name: string) =>
            v === v.toUpperCase() ? name.toUpperCase() : v === lower ? name.toLowerCase() : name;
        const nameAt = (place: number) => names[((place % names.length) + names.length) % names.length];
        return { kind: `name ${list}`, at, held: (place) => ({ ...held, v: cased(nameAt(place)) }) };
    }
    // The number a text ends with, else the one it starts with, as Excel counts "Item 1" and "1 apple".
    const match = /^(.*?)(\d+)$/s.exec(v) ?? /^()(\d+)(\D.*)$/s.exec(v);
    if (!match || match[2].length > MOST_DIGITS) return null;
    const [, before, digits, after = ''] = match;
    const ordinal = /^(st|nd|rd|th)$/i.test(after);
    const width = digits.startsWith('0') ? digits.length : 0;
    const suffix = (size: number) => {
        if (!ordinal) return after;
        const tens = size % 100;
        const english = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][size % 10] ?? 'th');
        return after === after.toUpperCase() ? english.toUpperCase() : english;
    };
    return {
        kind: JSON.stringify(['text', before, ordinal || after]),
        at: Number(digits),
        // A count below zero loses its sign, as in Excel, where "Item 1" filled up reads "Item 0", "Item 1".
        held: (at) => {
            const size = Math.abs(at);
            return { ...held, v: `${before}${String(size).padStart(width, '0')}${suffix(size)}` };
        },
    };
}

// The number `nth` steps past the run's last cell stands at, or null where the run repeats.
function counting(run: readonly Counter[], lone: number): ((nth: number) => number) | null {
    const values = run.map(({ at }) => at);
    const { kind } = run[0];
    const last = values[values.length - 1];
    if (values.length === 1) {
        if (kind === 'number') return null;
        // A time alone goes on by an hour; a date, with a time or not, by a day.
        const step = kind === 'date' && last >= 0 && last < 1 ? lone / 24 : lone;
        return (nth) => last + step * (nth + 1);
    }
    if (kind === 'date') {
        const months = monthStep(values);
        if (months !== null) return (nth) => addMonths(values[0], months * (values.length + nth));
    }
    if (kind === 'number' || kind === 'date') {
        // The least-squares line through the values, as Excel's fill handle draws it.
        const meanX = (values.length - 1) / 2;
        const meanY = values.reduce((sum, value) => sum + value, 0) / values.length;
        let covariance = 0;
        let variance = 0;
        for (const [x, y] of values.entries()) {
            covariance += (x - meanX) * (y - meanY);
            variance += (x - meanX) ** 2;
        }
        const slope = covariance / variance;
        return (nth) => meanY + slope * (values.length + nth - meanX);
    }
    const step = values[1] - values[0];
    if (values.some((value, at) => at > 0 && value - values[at - 1] !== step)) return null;
    return (nth) => last + step * (nth + 1);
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
