import { describe, expect, test } from 'bun:test';
import { format, formatColor } from 'numfmt';
import {
    formatKind,
    formatLanguage,
    formatLanguageNumbers,
    numberColor,
    numberDisplay,
    numberFormatError,
} from '../../format';
import { valueAsText } from '../../format/number-display';
import { NA } from '../../values/errors';
import { grouped, seeded, typedDecimal } from './typed-decimal';

// A day before day 0 has its own weekday, with or without a time: 15 March 1512 was a Friday, and -0.25 is the
// evening of Friday 29 December 1899.
const WEEKDAYS_BEFORE_DAY_0 = [
    [-7, 'dddd', 'Saturday'],
    [-7, 'ddd', 'Sat'],
    [-7, 'aaaa', 'Saturday'],
    [-7, 'aaa', 'Sat'],
    [-8, 'dddd', 'Friday'],
    [-141639, 'dddd', 'Friday'],
    [-141639, 'ddd d mmm yyyy', 'Fri 15 Mar 1512'],
    [-0.25, 'dddd', 'Friday'],
    [-0.25, 'aaa', 'Fri'],
    [-1.25, 'dddd', 'Thursday'],
] as const;

// A time that rounds up to midnight at the last unit shown is midnight of the next day. Excel's rows.
const MIDNIGHT_CARRIES = [
    [45000.999995, 'yyyy-mm-dd hh:mm:ss', '2023-03-16 00:00:00'],
    // Excel for the web, 22 Nov 2026.
    [45000.999995, 'dddd', 'Thursday'],
    [45000.999995, 'yyyy-mm-dd', '2023-03-16'],
    [45292.9999999, 'm/d/yy', '1/2/24'],
    [45657.999999, 'm/d/yyyy h:mm', '1/1/2025 0:00'],
    [45000.9999999, 'yyyy-mm-dd hh:mm:ss.0', '2023-03-16 00:00:00.0'],
    [45000.999999, 'yyyy-mm-dd hh:mm:ss.00', '2023-03-15 23:59:59.91'],
    [45000.99999, 'yyyy-mm-dd hh:mm', '2023-03-15 23:59'],
    [45000.99999, 'yyyy-mm-dd hh', '2023-03-15 23'],
    [45000.99999, 'yyyy-mm-dd', '2023-03-15'],
    [0.999995, 'h:mm:ss AM/PM', '12:00:00 AM'],
] as const;

// A decimal that ends in a 5 is rounded as that decimal, away from zero, though the double under it can lie just
// under the half. Excel's rows.
const TIES = [
    [1.005, '0.00', '1.01'],
    [-1.005, '0.00', '-1.01'],
    [74.945, '#,##0.00', '74.95'],
    [260.405, '0.00', '260.41'],
    [0.01005, '0.00%', '1.01%'],
    [1.005, '0.00E+00', '1.01E+00'],
    [1005, '0.00,', '1.01'],
    [0.1 * 2.85, '0.00', '0.29'],
    [1.5 * 0.67, '0.00', '1.01'],
] as const;

// A fraction that rounds to a whole is that whole, with blanks where the fraction stood. Excel's rows.
const FRACTIONS = [
    [5.9, '# ?/?', '6    '],
    [5.99, '# ??/??', '6      '],
    [0.99, '# ?/?', '1    '],
    [-5.9, '# ?/?', '-6    '],
    [5.5, '# ?/?', '5 1/2'],
    [0.96, '?/?', '1/1'],
    [5.96, '# ?/8', '6    '],
    // Excel for the web, 22 Nov 2026.
    [1.005, '?/?', '1/1'],
    [1528382.024, '?/?', '1528382/1'],
    [0.996, '?/?', '1/1'],
    [2.999, '?/?', '3/1'],
] as const;

// A thousands comma before a percent divides by a thousand too; one after it is a literal comma. Excel for the web,
// 22 Nov 2026.
const PERCENT_SCALES = [
    [1, '0,%', '0%'],
    [1, '#,##0,%', '0%'],
    [1234, '0,%', '123%'],
    [1234567, '#,##0,%', '123,457%'],
    [1, '0%,', '100%,'],
] as const;

// Where only the first of three sections states a condition, the second is for numbers below zero and the third for the
// rest. Excel for the web, 28 Dec 2026.
const FIRST_CONDITION_ONLY = [
    [-5, '[>0.5]#,##0;-#,##0;-', '-5'],
    [0, '[>0.5]#,##0;-#,##0;-', '-'],
    [0.4, '[>0.5]#,##0;-#,##0;-', '-'],
    [-5, '[>100]0;"b"0;"c"0', 'b5'],
    [0, '[>100]0;"b"0;"c"0', 'c0'],
    [5, '[>100]0;"b"0;"c"0', 'c5'],
    [-5, '[<-2]"a"0;"b"0;"c"0', 'a5'],
] as const;

// Two sections, or a second condition. Excel's rows of the same day.
const OTHER_CONDITIONS = [
    [-5, '[>100]0;[>50]"b"0;"c"0', '-c5'],
    [-5, '[>100]0;[<-2]"b"0;"c"0', 'b5'],
    [-1, '[>100]0;[<-2]"b"0;"c"0', '-c1'],
    [-1, '[>2]0;"b"0', '-b1'],
    [-5, '[<100]0;"b"0', '-5'],
    [0, '[>0]0;"b"0', 'b0'],
] as const;

// The day half in any letter case, as one letter or two. Excel's rows.
const DAY_HALVES = [
    [0.02, 'hh:mm a/p', '12:28 a'],
    [0.52, 'h:mm A/p', '12:28 p'],
    [0.52, 'h:mm a/P', '12:28 P'],
    [0.52, 'h:mm AM/pm', '12:28 PM'],
    [0.02, 'h:mm am/pm', '12:28 AM'],
] as const;

// numfmt defects, each with what it answers today and Excel's row. Half a second whose double lies under the half
// rounds up.
const NUMFMT_DEFECTS = [
    [0.5 + 0.5 / 86400, 'hh:mm:ss', '12:00:01', '12:00:00'],
    [-5, '[>0]0;"b"0', '-b5', 'b5'],
] as const;

describe('a number is shown as its 15 digit decimal', () => {
    test.each(TIES)('%p under %s rounds its half away from zero', (value, fa, right) => {
        expect(valueAsText(value, fa)).toBe(right);
        expect(numberDisplay(value, fa)).toBe(right);
    });

    test.each(FRACTIONS)('%p under %s is the nearest fraction', (value, fa, right) => {
        expect(valueAsText(value, fa)).toBe(right);
    });

    test('a number under 1E-6 has its digits', () => {
        expect(valueAsText(1 / 3000000, '0.0000000000')).toBe('0.0000003333');
        expect(valueAsText(0.000000123456, '0.000000000')).toBe('0.000000123');
        expect(valueAsText(1e-10, '0.00000000000000')).toBe('0.00000000010000');
        expect(numberDisplay(1e-7, '0.0000000')).toBe('0.0000001');
    });

    test('digits past the 15th are zeros', () => {
        expect(valueAsText(Math.PI, '0.000000000000000000')).toBe('3.141592653589790000');
        expect(valueAsText(0.1 + 0.2, '0.00000000000000000')).toBe('0.30000000000000000');
        expect(numberDisplay(1 / 3, '0.00000000000000000000')).toBe('0.33333333333333300000');
    });

    test('a 5 that is shown stays as it is', () => {
        expect(valueAsText(2.5, '0.000000000000000')).toBe('2.500000000000000');
        expect(valueAsText(0.5, '0.0000000000000000')).toBe('0.5000000000000000');
        expect(valueAsText(33944.5, '0.00000000000')).toBe('33944.50000000000');
        expect(valueAsText(1.005, '0.000')).toBe('1.005');
        expect(valueAsText(1.005, '0.0')).toBe('1.0');
    });

    test('every typed decimal is that decimal rounded, a half away from zero', () => {
        const random = seeded(20261112);
        for (let run = 0; run < 30000; run += 1) {
            const decimals = Math.floor(random() * 8);
            const { typed, rounded, negative } = typedDecimal(random, decimals);
            const zeros = decimals === 0 ? '' : `.${'0'.repeat(decimals)}`;
            const value = Number(typed);
            const sign = negative && Number(rounded) !== 0 ? '-' : '';
            const money = negative ? `($${grouped(rounded)})` : `$${grouped(rounded)}`;
            expect([typed, valueAsText(value, `0${zeros}`)]).toEqual([typed, sign + rounded]);
            expect([typed, numberDisplay(value, `#,##0${zeros}`)]).toEqual([typed, sign + grouped(rounded)]);
            expect([typed, valueAsText(value, `$#,##0${zeros};($#,##0${zeros})`)]).toEqual([typed, money]);
        }
    });
});

test.each(DAY_HALVES)('%p under %s names the half of the day', (value, fa, right) => {
    expect(numberDisplay(value, fa)).toBe(right);
    expect(valueAsText(value, fa)).toBe(right);
});

describe('a format with a condition', () => {
    test.each([...FIRST_CONDITION_ONLY, ...OTHER_CONDITIONS])('%p under %s', (value, fa, right) => {
        expect(numberDisplay(value, fa)).toBe(right);
        expect(valueAsText(value, fa)).toBe(right);
    });

    test('a bracket or a semicolon in a quoted text starts no section', () => {
        expect(numberDisplay(5, '[>100]0;"b;[<0]"0;"c"0')).toBe('c5');
        expect(numberDisplay(-5, '"[>1];;"0')).toBe('-[>1];;5');
    });

    test('a third section for text leaves the second the rest', () => {
        expect(numberDisplay(5, '[>100]0;"b"0;@')).toBe('b5');
    });

    // The format of three real workbooks.
    test('a share up to 100% takes the third section, and its color', () => {
        const fa = '[Red][>1]">100 %";[Red]\\(0.0%\\);0.0_)%';
        expect([2, 0.05, -0.05].map((value) => numberDisplay(value, fa))).toEqual(['>100 %', '5.0 %', '(5.0%)']);
        expect([2, 0.05, -0.05].map((value) => numberColor(value, fa))).toEqual(['#ff0000', undefined, '#ff0000']);
    });
});

describe('numberDisplay', () => {
    test('General clears float noise', () => {
        expect(numberDisplay(0.1 + 0.2)).toBe('0.3');
        expect(numberDisplay(271.21000000000004, 'General')).toBe('271.21');
    });

    test('a mask renders the exact value', () => {
        expect(numberDisplay(0.1 + 0.2, '0.00')).toBe('0.30');
    });

    test("General shows Excel's default-width General", () => {
        expect(numberDisplay(123456789012)).toBe('1.23457E+11');
        expect(numberDisplay(1234567.891234)).toBe('1234567.891');
        expect(numberDisplay(-0.1 - 0.2)).toBe('-0.3');
        expect(numberDisplay(1e21)).toBe('1E+21');
        expect(numberDisplay(1.23456789e-7)).toBe('1.23457E-07');
    });

    test('General keeps tiny values instead of rounding them to 0', () => {
        expect(numberDisplay(1.5e-10)).toBe('1.5E-10');
    });

    test('an infinite value shows as Infinity, whatever the mask', () => {
        expect(numberDisplay(Infinity)).toBe('Infinity');
        expect(numberDisplay(-Infinity, '0.00')).toBe('-Infinity');
    });

    test('a malformed format renders General instead of throwing', () => {
        expect(numberDisplay(1234.5, '#,##0;;;;;')).toBe('1234.5');
        expect(numberDisplay('abc', '[')).toBe('abc');
    });

    test('text and booleans render through the mask', () => {
        expect(numberDisplay('abc', '0.00')).toBe('abc');
        expect(numberDisplay(true)).toBe('TRUE');
        expect(numberDisplay(undefined)).toBe('');
    });

    test('a mask renders exponent-form values through the mask', () => {
        expect(numberDisplay(1.5e-10, '0.00E+00')).toBe('1.50E-10');
        expect(numberDisplay(2e-7, '0.00%')).toBe('0.00%');
    });
});

// numfmt names a color in lowercase, and gives the hex of a numbered one.
describe('numberColor', () => {
    test.each([
        [-5, '0;[Red]-0', '#ff0000'],
        [5, '0;[Red]-0', undefined],
        [-5, '[Red]0;-0', undefined],
        [5, '[Black]0', '#000000'],
        [5, '[BLUE]0', '#0000ff'],
        [5, '[Cyan]0', '#00ffff'],
        [5, '[green]0', '#00ff00'],
        [5, '[Magenta]0', '#ff00ff'],
        [5, '[White]0', '#ffffff'],
        [5, '[Yellow]0', '#ffff00'],
        [5, '[Color 10]0', '#008000'],
        [20, '[Red][>10]0;[Blue]0', '#ff0000'],
        [2, '[Red][>10]0;[Blue]0', '#0000ff'],
        ['a', '[Blue]0', undefined],
        ['a', '0;0;0;[Red]@', '#ff0000'],
        [true, '0;0;0;[Red]@', '#ff0000'],
        [NA, '0;0;0;[Red]@', '#ff0000'],
        [5, '[$€-2] 0', undefined],
        [5, '[Red]0;;;;;', undefined],
        [5, undefined, undefined],
    ] as const)('%p under %s is %p', (value, fa, color) => {
        expect(numberColor(value, fa)).toBe(color);
    });
});

describe('formatKind', () => {
    test.each([
        ['date', ['yyyy-MM-dd', 'dd/MM/yyyy HH:mm:ss', 'MMM yyyy', 'dddd']],
        ['time', ['h:mm', 'h:mm:ss AM/PM', '[h]:mm:ss', 'mm:ss', '[m]:ss']],
        ['percent', ['0%', '#,##0.00%']],
        ['amount', ['General', '0.00', '€#,##0.00', '0.00E+00', '# ?/?', ';;;', 'a [broken']],
    ] as const)('%s', (kind, formats) => {
        expect(formats.map((fa) => [fa, formatKind(fa)])).toEqual(formats.map((fa) => [fa, kind]));
    });
});

describe('valueAsText', () => {
    test('a number under a format, rounded half away from zero', () => {
        expect(valueAsText(1234.567, '#,##0.00')).toBe('1,234.57');
        expect(valueAsText(0.5, '0')).toBe('1');
        expect(valueAsText(-0.5, '0')).toBe('-1');
        expect(valueAsText(0, '#')).toBe('');
        expect(valueAsText(1234.567, 'General')).toBe('1234.567');
    });

    test('a format that does not parse is null', () => {
        expect(valueAsText(1, 'TRUE')).toBeNull();
        expect(valueAsText(1, '"x')).toBeNull();
    });

    test("the day line is Google's: day 0 is 30 December 1899 and 1900 has no 29 February", () => {
        expect(valueAsText(0, 'yyyy-mm-dd')).toBe('1899-12-30');
        expect(valueAsText(1, 'yyyy-mm-dd')).toBe('1899-12-31');
        expect(valueAsText(60, 'yyyy-mm-dd')).toBe('1900-02-28');
        expect(valueAsText(61, 'yyyy-mm-dd')).toBe('1900-03-01');
        expect(valueAsText(2958465, 'yyyy-mm-dd')).toBe('9999-12-31');
        expect(numberDisplay(60, 'd mmm yyyy')).toBe('28 Feb 1900');
        expect(numberDisplay(0, 'dddd')).toBe('Saturday');
    });

    test('a negative number is a day before day 0', () => {
        expect(valueAsText(-1, 'yyyy-mm-dd')).toBe('1899-12-29');
        expect(valueAsText(-141639, 'yyyy-mm-dd')).toBe('1512-03-15');
        expect(valueAsText(-0.25, 'yyyy-mm-dd hh:mm')).toBe('1899-12-29 18:00');
        expect(valueAsText(-693593, 'yyyy-mm-dd')).toBe('0001-01-01');
        expect(numberDisplay(-1, 'd mmm yyyy')).toBe('29 Dec 1899');
        expect(valueAsText(-5, '0;(0);zero;@')).toBe('(5)');
    });

    test('a weekday from six days before day 0 on has its name', () => {
        expect(valueAsText(-6, 'dddd')).toBe('Sunday');
        expect(valueAsText(-1, 'ddd')).toBe('Fri');
        expect(valueAsText(-1, 'aaaa')).toBe('Friday');
    });

    test.each(WEEKDAYS_BEFORE_DAY_0)('the weekday of %p under %s', (serial, fa, right) => {
        expect(valueAsText(serial, fa)).toBe(right);
    });

    test.each(MIDNIGHT_CARRIES)('%p under %s at midnight', (serial, fa, right) => {
        expect(valueAsText(serial, fa)).toBe(right);
    });

    test('half a second rounds up to the next second', () => {
        expect(valueAsText(41787 + (10 * 3600 + 32 * 60 + 11.5) / 86400, 'hh:mm:ss')).toBe('10:32:12');
    });

    test.each(PERCENT_SCALES)('%p under %s scales by the commas before the percent', (value, fa, right) => {
        expect(valueAsText(value, fa)).toBe(right);
    });

    test.each(NUMFMT_DEFECTS)('numfmt defect: %p under %s', (value, fa, today, right) => {
        expect(valueAsText(value, fa)).toBe(today);
        expect(valueAsText(value, fa)).not.toBe(right);
    });

    test('a number from 1E+21 on has its 15 digits and zeros', () => {
        expect(valueAsText(1e21, '0')).toBe('1000000000000000000000');
        expect(valueAsText(1e21, '#,##0')).toBe('1,000,000,000,000,000,000,000');
        expect(valueAsText(1e21, '0.00')).toBe('1000000000000000000000.00');
        expect(valueAsText(1.23456789012345e30, '0')).toBe('1234567890123450000000000000000');
        expect(valueAsText(1e300, '0')).toBe(`1${'0'.repeat(300)}`);
        expect(valueAsText(1e300, '0.0E+00')).toBe('1.0E+300');
    });

    test('a text goes through the text section of the format', () => {
        expect(valueAsText('a', '0;;;"t:"@')).toBe('t:a');
        expect(valueAsText('abc', '0.00')).toBe('abc');
        expect(valueAsText('abc', '')).toBe('abc');
        expect(valueAsText('abc', '"x')).toBeNull();
    });

    test('a number whose digits numfmt cannot write out is null', () => {
        expect(valueAsText(1e20, '# ?/?')).toBe('100000000000000000000    ');
        expect(valueAsText(1e22, '# ?/?')).toBeNull();
    });
});

describe('numberFormatError', () => {
    test('a format numfmt reads has none', () => {
        expect(numberFormatError(1234.5, '#,##0.00')).toBeNull();
        expect(numberFormatError('a', '@')).toBeNull();
    });

    test('a format numfmt refuses gives its reason', () => {
        expect(numberFormatError(1234.5, '#,##0.00"')).toBe('Illegal character: #,##0.00"');
        expect(numberFormatError(1, 'dd.,MM/yyyy')).toBe('Illegal format');
    });
});

// The patch keeps numfmt's merge of the last frozen options object, so each call still reads the options it is given.
describe("numfmt's options", () => {
    const EXCEL = Object.freeze({ leap1900: true });
    const GOOGLE = Object.freeze({ leap1900: false });

    test('two frozen options objects each give their own day', () => {
        for (let round = 0; round < 3; round += 1) {
            expect(format('yyyy-mm-dd', 1, EXCEL)).toBe('1900-01-01');
            expect(format('yyyy-mm-dd', 1, GOOGLE)).toBe('1899-12-31');
        }
        expect(format('yyyy-mm-dd', 1)).toBe('1900-01-01');
        expect(format('yyyy-mm-dd', 1, GOOGLE)).toBe('1899-12-31');
    });

    test('an options object changed between calls is read again', () => {
        const options = { leap1900: false };
        expect(format('yyyy-mm-dd', 1, options)).toBe('1899-12-31');
        options.leap1900 = true;
        expect(format('yyyy-mm-dd', 1, options)).toBe('1900-01-01');
    });

    test('formatColor reads its options, or none', () => {
        const INDEXED = Object.freeze({ indexColors: false });
        expect(formatColor('[Color 3]0', 1, INDEXED)).toBe(3);
        expect(formatColor('[Color 3]0', 1)).toBe('#FF0000');
        expect(formatColor('[Color 3]0', 1, INDEXED)).toBe(3);
    });

    test('a pattern read twice in a row and then another each format as their own', () => {
        expect(format('0.0', 1.25)).toBe('1.3');
        expect(format('0.0', 1.25)).toBe('1.3');
        expect(format('0.00', 1.25)).toBe('1.25');
        expect(format('0.0', 1.25)).toBe('1.3');
    });
});

test.each([
    ['40C', 'fr'],
    ['409', 'en-US'],
    ['de-CH', 'de-CH'],
    ['fr-FR', 'fr'],
    ['F800', undefined],
    ['xx-YY', undefined],
    ['', undefined],
])('the locale %p of a format is the language %p', (locale, language) => {
    expect(formatLanguage(locale)).toBe(language);
});

test.each([
    ['en-US', '409'],
    ['en-GB', '809'],
    ['nl-NL', '413'],
    ['nl-BE', '413'],
    ['de-CH', '807'],
    ['fr-FR', '40C'],
    ['pt-BR', '416'],
    ['nb-NO', '414'],
    ['nl', '413'],
    ['en-NZ', undefined],
    ['xx-YY', undefined],
])('the language %p has the number %p', (tag, number) => {
    expect(formatLanguageNumbers()(tag)).toBe(number);
});

test('a language’s number shows its days and months', () => {
    const numberOf = formatLanguageNumbers();
    for (const tag of ['fr-FR', 'nb-NO', 'pt-PT', 'ja-JP'])
        expect(numberDisplay(45_000, `[$-${numberOf(tag)}]dddd d MMMM`)).toBe(
            numberDisplay(45_000, `[$-${tag}]dddd d MMMM`),
        );
});
