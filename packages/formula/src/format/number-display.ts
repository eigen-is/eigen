// A value as an Excel number format shows it, such as 25% for 0.25 under 0%. Whatever shows a number goes through
// it, such as a cell's display string, a chart's value ticks and the TEXT function. A number is shown as the 15 digit
// decimal Excel holds and not as the double under it; a text, a boolean and an error take the text section, as in
// Excel. It is the package's one use of numfmt, behind an entry of its own that holds no engine, so a document or a
// slide formats a tick as the sheet does.

import { format, getFormatInfo } from 'numfmt';
import type { FormulaError } from '../values/errors';

export { isDateFormat } from 'numfmt';

type Shown = number | string | boolean | FormulaError | null | undefined;

// The day line is Google's: day 0 is 30 December 1899, a negative number is a day before it, and 1900 has no
// 29 February as it has in Excel. Frozen, as our numfmt patch then merges it with numfmt's defaults once.
const DAYS = Object.freeze({ leap1900: false });

// General is Excel's default-width General (1.23457E+11). The common formats, such as General, 0.00 and ;;;, answer here
// without numfmt: a call of it costs about half a microsecond, and the painter calls per cell.
export function numberDisplay(value: Shown, fa = 'General'): string {
    if (typeof value !== 'number') {
        if (fa.includes(';') || fa.includes('@')) return formatted(value, fa);
        if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
        return typeof value === 'object' && value !== null ? value.text : (value ?? '');
    }
    if (!Number.isFinite(value)) return value.toString();
    // The format that hides every number, which heat maps wear on all their cells.
    if (fa === ';;;') return '';
    const size = Math.abs(value);
    const general = fa === 'General';
    let decimals = 0;
    let grouped = false;
    let percent = false;
    if (general) {
        if (Number.isInteger(value) && size < 1e11) return String(value);
        if (size < 1e-4 || size >= 1e10) return formatted(value, fa);
        // Ten significant digits, which with the point fill General's eleven characters. Math.log10 of a number just
        // under 1E+10 is 10.
        decimals = size < 1 ? 9 : Math.max(9 - Math.floor(Math.log10(size)), 0);
    } else {
        // 0, 0.00, #,##0.0 and their percents.
        grouped = fa.startsWith('#,##');
        let at = grouped ? 4 : 0;
        if (fa[at] !== '0') return formatted(value, fa);
        at += 1;
        if (fa[at] === '.') {
            while (fa[at + decimals + 1] === '0') decimals += 1;
            if (decimals === 0) return formatted(value, fa);
            at += decimals + 1;
        }
        percent = fa[at] === '%';
        if (at + (percent ? 1 : 0) !== fa.length) return formatted(value, fa);
    }
    const shifted = (percent ? size * 100 : size) * 10 ** decimals;
    const whole = Math.floor(shifted);
    // numfmt rounds the 15 digit decimal, not the double, so a near half and a long number are its to round.
    if (shifted >= 1e13 || Math.abs(shifted - whole - 0.5) < 1e-13 * (shifted + 1)) return formatted(value, fa);
    const units = shifted - whole > 0.5 ? whole + 1 : whole;
    const digits = String(units).padStart(decimals + 1, '0');
    let integer = digits.slice(0, digits.length - decimals);
    let end = digits.length;
    if (general) while (end > integer.length && digits[end - 1] === '0') end -= 1;
    if (grouped) {
        for (let at = integer.length - 3; at > 0; at -= 3) integer = `${integer.slice(0, at)},${integer.slice(at)}`;
    }
    const fraction = digits.slice(digits.length - decimals, end);
    return `${value < 0 && units > 0 ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}${percent ? '%' : ''}`;
}

// What a number format shows: a day, a month or a year (a time beside it or not), a time alone, elapsed time included, a
// percent, or any other number.
export function formatKind(fa: string): 'date' | 'time' | 'percent' | 'amount' {
    const { type } = getFormatInfo(fa);
    if (type === 'datetime') return 'date';
    return type === 'date' || type === 'time' || type === 'percent' ? type : 'amount';
}

// What TEXT makes of a number or a text, and null where Excel answers #VALUE!: a format that does not parse, and a
// number too large for numfmt to write its digits out.
export function valueAsText(value: number | string, fa: string): string | null {
    try {
        const text = shown(fa, value);
        return typeof value === 'number' && Math.abs(value) >= 1e21 && text.includes('e+') ? null : text;
    } catch {
        return null;
    }
}

// Why numfmt cannot show a value in a format, for a dialog that says so, and null when it can.
export function numberFormatError(value: Shown, fa: string): string | null {
    try {
        shown(fa, value);
        return null;
    } catch (e) {
        return e instanceof Error ? e.message : String(e);
    }
}

function formatted(value: Shown, fa: string): string {
    try {
        return shown(fa, value);
    } catch {
        // numfmt throws on a malformed format, such as a number format read from a file.
        return shown('General', value);
    }
}

function shown(fa: string, value: Shown): string {
    return format(fa, typeof value === 'object' && value !== null ? value.text : value, DAYS);
}
