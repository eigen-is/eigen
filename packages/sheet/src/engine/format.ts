// Between a cell's value and its text, both ways. How the grid, a copy and the export show a value: its alignment, its
// color, where wrapped text breaks, a number on the clipboard. And what a typed text is: 25% is 0.25 in a percent
// format, and that format and the cell's own decide which one the cell then has. The writers of typed cells and the
// filter menu read text here; showing a number in its format is the formula package's numberDisplay.

import { formatKind, isError, numberColor } from '@workspace/formula/format';
import { parseDateTime, parseNumber, serialDate } from '@workspace/formula/text';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import type { Literal } from './book/handle';
import { isPlainNumber } from './validation';

// The formats of the menu's Date, Time and Date time, which a formula such as TODAY gives its cell too.
export const DATE_FORMAT = 'dd/MM/yyyy';
export const TIME_FORMAT = 'HH:mm:ss';
export const DATE_TIME_FORMAT = `${DATE_FORMAT} ${TIME_FORMAT}`;

// Excel's uppercase TRUE/FALSE, for a typed or imported boolean and a formula's alike.
export function booleanDisplay(value: boolean): string {
    return value ? 'TRUE' : 'FALSE';
}

// A cell's horizontal alignment code, 0 center, 1 left and 2 right, as the canvas and the HTML export draw it: its
// own, or General's for the value it holds, which puts a number right and a boolean or an error in the center.
export function horizontalAlign(look: Readonly<Pick<CellAttrs, 'ht'>>, value: Literal | null): '0' | '1' | '2' {
    const own = String(look.ht);
    if (own === '0' || own === '1' || own === '2') return own;
    if (typeof value === 'number') return '2';
    return typeof value === 'boolean' || isError(value) ? '0' : '1';
}

// A cell's vertical alignment code, 0 middle, 1 top and 2 bottom: its own, else the bottom, as in xlsx, Excel and
// Google Sheets. A cell stores none for the bottom it was never given, so every reader asks here.
export function verticalAlign(look: Readonly<Pick<CellAttrs, 'vt'>>): '0' | '1' | '2' {
    return look.vt === 0 ? '0' : look.vt === 1 ? '1' : '2';
}

// The color of a cell's text: the one its number format gives the value, else the look's own. An empty cell
// has no text for its format to color.
export function textColor(look: Readonly<Pick<CellAttrs, 'fa' | 'fc'>>, value: Literal | null): CellAttrs['fc'] {
    if (value === null) return look.fc;
    return numberColor(value, look.fa) ?? look.fc;
}

// A number as text, in a formula and on the clipboard: Excel's 15 significant digits, so 0.1+0.2 is "0.3", and
// E notation past 15 digits (1.23456789012346E+15) and, where JavaScript writes it, below 1E-6.
export function numberText(value: number): string {
    const rounded = Number(value.toPrecision(15));
    const text = Math.abs(rounded) >= 1e15 ? rounded.toExponential() : String(rounded);
    const [mantissa, exponent] = text.split('e');
    return exponent === undefined ? mantissa : `${mantissa}E${exponent[0]}${exponent.slice(1).padStart(2, '0')}`;
}

// Writes a number out in full, where its text would be in E notation, and a negative zero as 0.
const DIGITS = new Intl.NumberFormat('en', {
    useGrouping: false,
    maximumSignificantDigits: 21,
    signDisplay: 'negative',
});

// A plain number as a search and a split read it: a whole one with every digit it holds, any other to 15, so the noise
// of 0.1+0.2 is left out.
export function plainNumberText(value: number): string {
    return DIGITS.format(Number.isInteger(value) ? value : Number(numberText(value)));
}

// Wrap breaks text alone: a number, a date, a boolean and an error stay on one line and clip, as in Excel and Google.
export function wrapsText(tb: string | undefined, value: unknown): boolean {
    return tb === '2' && typeof value === 'string';
}

// Where a wrapped line may break besides a line break: after a space, a hyphen, an en or em dash, or a CJK character,
// which stands for a word. A word of any other script breaks only where it is longer than its line.
export function breaksLineAfter(code: number): boolean {
    return (
        code === 32 ||
        code === 45 ||
        code === 0x2013 ||
        code === 0x2014 ||
        (code >= 0x3000 && code <= 0x9fff) ||
        (code >= 0xac00 && code <= 0xd7af) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xff00 && code <= 0xffef)
    );
}

// One number with the marks an amount has, such as "(€1,000.50)" or "-12.5 %": what stands before the digits, the
// digits with their commas, the decimals and what stands behind.
const AMOUNT = /^([\s(+\-\p{Sc}]*)(?=[.\d])([\d,]*)(?:\.(\d*))?([\s)%\p{Sc}]*)$/u;

// The time a text ends with, such as 13:45 or 1:45:30 PM: its hours, its seconds and its half of the day.
const CLOCK = /(?:^|\s)(\d{1,4}):[0-5]\d(:[0-5]\d)?(\s?[AP]M)?$/i;

const YEAR_FIRST = /^\d{4}([/-])\d\d?\1\d\d?$/;

// A date with its month by name, by what comes first: the day, the year or the month. A year is two or four digits.
const WRITTEN =
    /^(?:\d\d?[ /-]*[a-z]+(?:[ /-]*\d\d(?:\d\d)?)?|\d{4}[ /-]*[a-z]+(?:[ /-]*\d\d?)?|[a-z]+[ /-]*\d[\d, ]*)$/i;

// A day and a month alone. One that touches its day or a mark before it, such as MAR1 or JUN-24, is a code.
const YEARLESS = /^(?:\d\d?[ /-]+[a-z]+|[a-z]+ +\d\d?)$/i;

// A year of four digits before this one is a part of a code, such as 1234-5-6, as Excel has no such dates.
const FIRST_YEAR = 1900;

// Hours, minutes or seconds that count on past a day, an hour or a minute, as in [h]:mm.
const ELAPSED = /\[(?:h+|m+|s+)\]/i;

// The no-break spaces that text copied from a web page has where a person types a space, as in 5 €.
const NO_BREAK_SPACE = /[\u00a0\u202f]/g;

// More digits than the 15 a number is sure to keep, such as a card or an ID number.
const LONG_DIGITS = /^\d{16,}$/;

// A person's typed text as a number, a boolean or itself, with the number format a number brings: 1,000.50 is 1000.5 in
// #,##0.00, and 3.5 brings none, as in Excel. A date without a year is of `year`, or text when none is given.
export function parseCellInput(text: string, year?: number): { value: string | number | boolean; fa?: string } {
    const typed = text.replace(NO_BREAK_SPACE, ' ').trim();
    if (/^(true|false)$/i.test(text)) return { value: text.toUpperCase() === 'TRUE' };
    if (LONG_DIGITS.test(typed)) return { value: typed };
    if (isPlainNumber(typed)) return { value: Number(typed) };
    const amount = AMOUNT.exec(typed);
    const number = amount ? parseNumber(typed) : undefined;
    if (amount && number !== undefined) return { value: number, fa: amountFormat(amount) };
    return readDate(typed, year) ?? { value: text };
}

// A text the marks of a date or a time let through, as a formula reads it. Hours past a day alone are a duration.
function readDate(typed: string, year: number | undefined): { value: number; fa: string } | undefined {
    const clock = CLOCK.exec(typed);
    const date = clock ? typed.slice(0, clock.index).trimEnd() : typed;
    const elapsed = clock !== null && Number(clock[1]) > 23;
    if (date !== '' && (elapsed || !(YEAR_FIRST.test(date) || WRITTEN.test(date)))) return undefined;
    const yearless = YEARLESS.test(date);
    // The engine reads AM and PM only after a space.
    const value = parseDateTime(typed.replace(/\s?([AP]M)$/i, ' $1'), yearless ? year : undefined);
    if (value === undefined || Number(/\d{4}/.exec(date)?.[0] ?? FIRST_YEAR) < FIRST_YEAR) return undefined;
    // It also reads Feb 30 as 1 February 1930, another day than the text names.
    if (yearless && serialDate(Math.floor(value)).day !== Number(/\d+/.exec(date)?.[0])) return undefined;
    const time = clock && `${elapsed ? '[h]' : 'h'}:mm${clock[2] ? ':ss' : ''}${clock[3] ? ' AM/PM' : ''}`;
    return { value, fa: [date && dateFormat(date), time].filter(Boolean).join(' ') };
}

// The format that shows a date as it was typed, an all-digit one with its zeros.
function dateFormat(date: string): string {
    if (YEAR_FIRST.test(date)) return 'yyyy-MM-dd';
    return date
        .replace(/[a-z]+/i, (month) => (month.length === 3 ? 'MMM' : 'MMMM'))
        .replace(/\d{4}/, 'yyyy')
        .replace(/^(\d\d?\D+)\d\d$/, '$1yy')
        .replace(/0\d/, 'dd')
        .replace(/\d+/, 'd');
}

// A currency brings two decimals however it was typed, or 7.50 typed over €5 would show €8.
function amountFormat([, before, whole, fraction = '', behind]: RegExpExecArray): string | undefined {
    const grouped = whole.includes(',');
    const number = `${grouped ? '#,##0' : '0'}${fraction && `.${'0'.repeat(Math.min(fraction.length, 9))}`}`;
    if (behind.includes('%')) return `${number}%`;
    const [first = ''] = /\p{Sc}/u.exec(before) ?? [];
    const [last = ''] = /\s*\p{Sc}/u.exec(behind) ?? [];
    if (first || last) return `${first}#,##0.00${last}`;
    return grouped ? number : undefined;
}

// The number format a cell has once a number is typed into it: its own where that shows the kind of number typed, else
// the one the number brings. A time of day shows no duration, as 40:00 would be 16:00.
export function formatAfter(held: string, brought = 'General'): string {
    if (held === 'General') return brought;
    const heldKind = formatKind(held);
    const broughtKind = formatKind(brought);
    if (ELAPSED.test(brought) && !ELAPSED.test(held)) return brought;
    const own = currencyOf(held);
    const currency = currencyOf(brought);
    if (heldKind === broughtKind) return own && currency && !own.includes(currency) ? brought : held;
    return heldKind === 'percent' && broughtKind === 'amount' && !currency ? held : brought;
}

// The currency a number format shows, such as € in €0.00 and in Excel's [$€-409]0.00, whose [$ is no dollar.
export function currencyOf(fa: string): string | undefined {
    const found = /\[\$([^\]-]+)|(?<!\[)\p{Sc}/u.exec(fa);
    return found?.[1] ?? found?.[0];
}
