// A cell's value as text: what the grid shows, how General aligns it, and the type and format that typed input infers,
// such as "25%" read as 0.25 in a percent format. Its callers include the grid, the clipboard and the xlsx export. The
// number format itself is the formula package's numberDisplay, which a chart's ticks share.

import { isError, numberDisplay } from '@workspace/formula/format';
import { ERROR_LITERALS } from '@workspace/formula/text';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import numeral from 'numeral';
import type { Literal } from './book/handle';
import type { Cell, CellType } from './types';
import { ID_CARD_NUMBER, isdatetime, isPlainNumber, isRealNum } from './validation';

const DAY_MS = 86_400_000;
// Excel serial 1 is 1900-01-01, and serial 60 is the 1900-02-29 that never existed
// (the Lotus leap-year bug), so every date from 1900-03-01 on sits one day later.
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 31);
const LOTUS_LEAP_MS = Date.UTC(1900, 2, 1);

// A Date's Excel serial, from its local calendar fields: a Date a person typed or picked means that local day, which
// west of Greenwich is the day before in UTC.
export function dateToSerial(value: Date): number {
    const local = Date.UTC(
        value.getFullYear(),
        value.getMonth(),
        value.getDate(),
        value.getHours(),
        value.getMinutes(),
        value.getSeconds(),
        value.getMilliseconds(),
    );
    return (local - EXCEL_EPOCH_MS + (local >= LOTUS_LEAP_MS ? DAY_MS : 0)) / DAY_MS;
}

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

// A cell's vertical alignment code, 0 middle, 1 top and 2 bottom: its own, else the middle.
export function verticalAlign(look: Readonly<Pick<CellAttrs, 'vt'>>): '0' | '1' | '2' {
    return look.vt === 1 ? '1' : look.vt === 2 ? '2' : '0';
}

// A number as text, in a formula and on the clipboard: Excel's 15 significant digits, so 0.1+0.2 is "0.3", and
// E notation past 15 digits (1.23456789012346E+15) and, where JavaScript writes it, below 1E-6.
export function numberText(value: number): string {
    const rounded = Number(value.toPrecision(15));
    const text = Math.abs(rounded) >= 1e15 ? rounded.toExponential() : String(rounded);
    const [mantissa, exponent] = text.split('e');
    return exponent === undefined ? mantissa : `${mantissa}E${exponent[0]}${exponent.slice(1).padStart(2, '0')}`;
}

// Wrap breaks any value but a number, which stays on one line and clips, as in Excel and Google Sheets.
export function wrapsText(tb: string | undefined, value: unknown): boolean {
    return tb === '2' && typeof value !== 'number';
}

// A cell's text when it is rich text, which keeps it in its runs and neither in `v` nor `m`, so every reader of a value
// or a display reads one source; undefined otherwise.
function richText(cell: Cell | null | undefined): string | undefined {
    return cell?.ct?.t === 'inlineStr' && cell.ct.s?.length ? cell.ct.s.map((run) => run.v ?? '').join('') : undefined;
}

// The value a reader compares, sorts or counts: a rich cell's text, any other cell's `v`.
export function cellValue(cell: Cell | null | undefined): Cell['v'] {
    return cell ? (richText(cell) ?? cell.v) : undefined;
}

// A decimal as a person types one, such as "-1,000.50" or ".5": a sign, digits that commas group by threes, a point
// and its fraction. The groups are its first capture and the fraction its second.
const DECIMAL = /^\s*[+-]?(?=\.?\d)(?:\d+((?:,\d{3})+)|\d*)(?:\.(\d*))?\s*$/;

// A time of day on its own, such as 13:45 or 1:45:30 PM, which a cell holds as the fraction of a day it is.
const TIME = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?(?:\s?([AP]M))?$/i;

// The format a typed decimal asks for: grouped where it is, with its decimals, up to nine.
function decimalFormat([, groups, fraction]: RegExpExecArray): string {
    return `${groups ? '#,##0' : '0'}${fraction ? `.${'0'.repeat(Math.min(fraction.length, 9))}` : ''}`;
}

// The display text, type and value a person's typed input infers, such as "1,000.50" read as 1000.5 in #,##0.00.
export function parseCellInput(value: string | number | boolean): [string, CellType, string | number | boolean] {
    const text = String(value);
    const magnitude = Math.abs(parseFloat(text));
    let m = '';
    let ct: CellType = {};
    let v: string | number | boolean = value;
    const percent = text.endsWith('%');
    const decimal = DECIMAL.exec(percent ? text.slice(0, -1) : text);
    const time = TIME.exec(text);

    if (text.startsWith("'")) {
        m = text.substring(1);
        ct = { fa: '@', t: 's' };
    } else if (text.toUpperCase() === 'TRUE') {
        m = booleanDisplay(true);
        ct = { fa: 'General', t: 'b' };
        v = true;
    } else if (text.toUpperCase() === 'FALSE') {
        m = booleanDisplay(false);
        ct = { fa: 'General', t: 'b' };
        v = false;
    } else if (ERROR_LITERALS.includes(text)) {
        m = text;
        ct = { fa: 'General', t: 'e' };
    } else if (ID_CARD_NUMBER.test(text)) {
        m = text;
        ct = { fa: '@', t: 's' };
    } else if (
        isRealNum(value) &&
        Number.isFinite(magnitude) &&
        magnitude > 0 &&
        (magnitude >= 1e11 || magnitude < 1e-9)
    ) {
        v = parseFloat(text);
        const [, digits] = /\.(\d+)e/.exec(v.toExponential()) ?? [];
        const fa = digits ? `#0.${'0'.repeat(Math.min(digits.length, 5))}E+00` : '#0.E+00';
        ct = { fa, t: 'n' };
        m = numberDisplay(v, fa);
    } else if (text.includes('%')) {
        if (percent && decimal) {
            const fa = `${decimalFormat(decimal)}%`;
            ct = { fa, t: 'n' };
            v = numeral(value).value() ?? 0;
            m = numberDisplay(v, fa);
        } else {
            m = text;
            ct = { fa: '@', t: 's' };
        }
    } else if (decimal && /[.,]/.test(text)) {
        const fa = decimalFormat(decimal);
        ct = { fa, t: 'n' };
        v = Number(text.replace(/,/g, ''));
        m = numberDisplay(v, fa);
    } else if (isPlainNumber(value)) {
        v = parseFloat(text);
        m = numberDisplay(v);
        ct = { fa: 'General', t: 'n' };
    } else if (isdatetime(value, '24') && (text.indexOf('.') > -1 || text.indexOf(':') > -1 || text.length < 16)) {
        v = dateToSerial(new Date(text.replace(/-/g, '/')));

        let fa: string;
        if (v.toString().indexOf('.') > -1) {
            if (text.length > 18) {
                fa = 'yyyy-MM-dd hh:mm:ss';
            } else if (text.length > 11) {
                fa = 'yyyy-MM-dd hh:mm';
            } else {
                fa = 'yyyy-MM-dd';
            }
        } else {
            fa = 'yyyy-MM-dd';
        }

        ct = { fa, t: 'd' };
        m = numberDisplay(v, fa);
    } else if (isdatetime(value, '12') && (text.indexOf('.') > -1 || text.indexOf(':') > -1 || text.length < 20)) {
        v = dateToSerial(
            new Date(
                text
                    .replace(/-/g, '/')
                    .replace(/(AM|PM)/gi, ' $1')
                    .replace(/ {2,}/g, ' '),
            ),
        );

        let fa: string;
        if (v.toString().indexOf('.') > -1) {
            if (text.length > 20) {
                fa = 'yyyy-MM-dd hh:mm:ss AM/PM';
            } else if (text.length > 13) {
                fa = 'yyyy-MM-dd hh:mm AM/PM';
            } else {
                fa = 'yyyy-MM-dd';
            }
        } else {
            fa = 'yyyy-MM-dd';
        }

        ct = { fa, t: 'd' };
        m = numberDisplay(v, fa);
    } else if (time && Number(time[1]) <= (time[4] ? 12 : 23)) {
        const [, hour, minute, second = '0', half] = time;
        const hours = half ? (Number(hour) % 12) + (half.toUpperCase() === 'PM' ? 12 : 0) : Number(hour);
        v = (hours * 3600 + Number(minute) * 60 + Number(second)) / 86400;
        const fa = `hh:mm${time[3] ? ':ss' : ''}${half ? ' AM/PM' : ''}`;
        ct = { fa, t: 'd' };
        m = numberDisplay(v, fa);
    } else {
        m = text;
        ct = { fa: 'General', t: 'g' };
    }

    return [m, ct, v];
}
