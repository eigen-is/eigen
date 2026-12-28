// A value as an Excel number format shows it, such as 25% for 0.25 under 0%, and the color the format gives it. Whatever
// shows a number goes through it, such as a cell's display string, a chart's value ticks and the TEXT function. A number
// is shown as the 15 digit decimal Excel holds and not as the double under it; a text, a boolean and an error take the
// text section, as in Excel. It is the package's one use of numfmt, behind an entry of its own that holds no engine, so
// a document or a slide formats a tick as the sheet does.

import type { FormatOptions, LocaleData } from 'numfmt';
import {
    format,
    formatColor,
    getFormatInfo,
    getLocale,
    listLocales,
    TOKEN_BREAK,
    TOKEN_CONDITION,
    TOKEN_TEXT,
    tokenize,
} from 'numfmt';
import type { FormulaError } from '../values/errors';

export type { Token as FormatToken } from 'numfmt';
// tokenize throws on a format no reader can parse.
export { isDateFormat, tokenize as formatTokens } from 'numfmt';

type Shown = number | string | boolean | FormulaError | null | undefined;

// The day line is Google's: day 0 is 30 December 1899, a negative number is a day before it, and 1900 has no
// 29 February as it has in Excel. Frozen, as our numfmt patch then merges it with numfmt's defaults once.
const DAYS: Readonly<Partial<FormatOptions>> = Object.freeze({ leap1900: false });

// Excel's color for each name a format can use. CSS has another green.
const NAMED_COLORS: Readonly<Record<string, string>> = {
    black: '#000000',
    blue: '#0000ff',
    cyan: '#00ffff',
    green: '#00ff00',
    magenta: '#ff00ff',
    red: '#ff0000',
    white: '#ffffff',
    yellow: '#ffff00',
};

// A condition with two semicolons after it. numfmt's tokenize takes microseconds, so no other format goes through it.
const MAY_HIDE_CONDITION = /\[[<>=].*;.*;/s;

// General is Excel's default-width General (1.23457E+11). The common formats, such as General, 0.00 and ;;;, answer here
// without numfmt: a call of it costs about half a microsecond, and the painter calls per cell.
export function numberDisplay(value: Shown, fa = 'General'): string {
    if (typeof value !== 'number') {
        if (fa.includes(';') || fa.includes('@')) return formatted(value, fa);
        if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
        return String(plain(value) ?? '');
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

// The color a format such as 0;[Red]-0 gives a value, as a hex, or undefined where the section the value takes names
// none. The painter calls this per cell too, so a format without a bracket never reaches numfmt.
export function numberColor(value: Shown, fa = 'General'): string | undefined {
    if (!fa.includes('[')) return undefined;
    try {
        const color = formatColor(withNegativeSection(fa), plain(value), DAYS);
        // numfmt gives a name, or the hex of a numbered color such as [Color 10].
        return typeof color === 'string' ? (NAMED_COLORS[color] ?? color) : undefined;
    } catch {
        return undefined;
    }
}

// What a number format shows: a day, a month or a year (a time beside it or not), a time alone, elapsed time included, a
// percent, or any other number.
export function formatKind(fa: string): 'date' | 'time' | 'percent' | 'amount' {
    const { type } = getFormatInfo(fa);
    if (type === 'datetime') return 'date';
    return type === 'date' || type === 'time' || type === 'percent' ? type : 'amount';
}

// The language of a format's locale, which the format gives as a tag, fr-FR, or as Windows' number for it, 40C. It names
// a country only where the language is written more ways than one, such as de-CH.
export function formatLanguage(locale: string): string | undefined {
    const data = getLocale(/^[0-9A-F]+$/i.test(locale) ? Number.parseInt(locale, 16) : locale);
    return data && listLocales().find((known) => getLocale(known) === data);
}

// Finds Windows' number for a language's tag, as an Excel format holds it, such as 413 for nl-NL. None for a language
// numfmt doesn't know, and for plain English, which a format without a language shows. numfmt lists no numbers, so every
// one is asked for its language here, which takes a few milliseconds: keep the finder.
export function formatLanguageNumbers(): (tag: string) => string | undefined {
    const numbers = new Map<LocaleData, string>();
    for (let number = 1; number <= 0x7fff; number++) {
        const data = getLocale(number);
        if (data && data !== getLocale('en') && !numbers.has(data))
            numbers.set(data, number.toString(16).toUpperCase());
    }
    return (tag) => {
        // numfmt keeps the number of Norwegian Bokmål under no alone.
        const data = getLocale(tag.replace(/^nb\b/, 'no'));
        return data && numbers.get(data);
    };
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
    return format(withNegativeSection(fa), plain(value), DAYS);
}

// In a format of three number sections where only the first states a condition, such as [>100]0;"b"0;"c"0, Excel shows a
// number below zero in the second and any other in the third. numfmt needs that condition written out.
function withNegativeSection(fa: string): string {
    if (!MAY_HIDE_CONDITION.test(fa)) return fa;
    const sections = [{ start: 0, types: new Set<string>() }];
    let end = 0;
    for (const { type, raw } of tokenize(fa)) {
        end += raw.length;
        if (type === TOKEN_BREAK) sections.push({ start: end, types: new Set() });
        else sections.at(-1)?.types.add(type);
    }
    const [first, second, third] = sections;
    if (!first?.types.has(TOKEN_CONDITION) || !second || !third) return fa;
    if (second.types.has(TOKEN_CONDITION) || third.types.has(TOKEN_TEXT)) return fa;
    return `${fa.slice(0, second.start)}[<0]${fa.slice(second.start)}`;
}

// An error as its text, which is how numfmt reads one.
function plain(value: Shown) {
    return typeof value === 'object' && value !== null ? value.text : value;
}
