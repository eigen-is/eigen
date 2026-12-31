import { describe, expect, test } from 'bun:test';
import { numberDisplay } from '@workspace/formula/format';
import { parseDateTime, parseNumber } from '@workspace/formula/text';
import { formatAfter, numberText, parseCellInput, textColor, wrapsText } from '../../engine/format';

describe('engine/format — numberText', () => {
    test('15 significant digits, so float noise stays hidden', () => {
        expect(numberText(0.1 + 0.2)).toBe('0.3');
        expect(numberText(1 / 3)).toBe('0.333333333333333');
        expect(numberText(-12.5)).toBe('-12.5');
        expect(numberText(123456789012345)).toBe('123456789012345');
    });

    test('a number past 15 digits is E notation with a two-digit exponent, as is one below 1E-6', () => {
        expect(numberText(1e21)).toBe('1E+21');
        expect(numberText(1234567890123456)).toBe('1.23456789012346E+15');
        expect(numberText(2 ** 60)).toBe('1.15292150460685E+18');
        expect(numberText(1e-7)).toBe('1E-07');
    });
});

// The painter reads a value with no type beside it. An old cell wraps by the same rule, and its type marks a number
// it holds as a string.
describe('engine/format — wrapsText', () => {
    test('wrap breaks text alone, as Excel and Google draw a number, a date and a boolean on one line', () => {
        expect([wrapsText('2', 'a b'), wrapsText('2', true), wrapsText('2', null)]).toEqual([true, false, false]);
        expect([wrapsText('2', 45_000), wrapsText('1', 'a b'), wrapsText(undefined, 'a b')]).toEqual([
            false,
            false,
            false,
        ]);
    });
});

test("engine/format — textColor: an empty cell has its own color, never its format's", () => {
    const look = { fa: '[Red]0;[Red]0;[Red]0;[Red]@', fc: '#00aa00' };
    expect([textColor(look, null), textColor(look, 'a')]).toEqual(['#00aa00', '#ff0000']);
});

// A typed text, the value it is, the number format it brings and what a General cell then shows.
describe('engine/format — parseCellInput', () => {
    test.each([
        ['42', 42, undefined, '42'],
        ['007', 7, undefined, '7'],
        ['.5', 0.5, undefined, '0.5'],
        ['1.5 ', 1.5, undefined, '1.5'],
        ['1.5e3', 1500, undefined, '1500'],
        ['1234567890.123457', 1234567890.123457, undefined, '1234567890'],
        ['1e12', 1000000000000, undefined, '1E+12'],
        ['123456789012345', 123456789012345, undefined, '1.23457E+14'],
        ['1,000', 1000, '#,##0', '1,000'],
        ['1,000,000.50', 1000000.5, '#,##0.00', '1,000,000.50'],
        ['-1,000.5', -1000.5, '#,##0.0', '-1,000.5'],
        ['1,000.12345678901', 1000.12345678901, '#,##0.000000000', '1,000.123456789'],
        ['25%', 0.25, '0%', '25%'],
        ['12.5%', 0.125, '0.0%', '12.5%'],
        ['1.%', 0.01, '0%', '1%'],
        ['€5', 5, '€#,##0.00', '€5.00'],
        ['$1,234.5', 1234.5, '$#,##0.00', '$1,234.50'],
        ['£5.123', 5.123, '£#,##0.00', '£5.12'],
        ['€.5', 0.5, '€#,##0.00', '€0.50'],
        ['5€', 5, '#,##0.00€', '5.00€'],
        ['5 €', 5, '#,##0.00 €', '5.00 €'],
        ['-€5', -5, '€#,##0.00', '-€5.00'],
        ['(5)', -5, undefined, '-5'],
        ['(1,234.50)', -1234.5, '#,##0.00', '-1,234.50'],
        ['(€5)', -5, '€#,##0.00', '-€5.00'],
        ['(5 €)', -5, '#,##0.00 €', '-5.00 €'],
        ['€5%', 0.05, '0%', '5%'],
        ['true', true, undefined, 'TRUE'],
        ['FALSE', false, undefined, 'FALSE'],
    ] as const)('%p is %p in the format %p, shown as %p', (typed, value, fa, shown) => {
        const read = parseCellInput(typed);
        expect(read).toEqual({ value, fa });
        expect(numberDisplay(read.value, fa)).toBe(shown);
    });

    test.each([
        ['words', ['', 'hello world', 'Infinity', '0x10', '1e999', "'00123", '#DIV/0!', '.', '5k']],
        ['broken numbers', ['1,0000', '1.2.3', '1 2', '(-5)', '٥']],
        ['a comma for decimals', ['1,5', '€1.234,56']],
        ['a currency by its letters, or twice', ['5 EUR', '$5$']],
        ['ratios, fractions and codes', ['16:9', '9:5', '1/2', '1 1/2', '1/2024', '1-2-3', '5/1/2026', '4 PM']],
        ['no day of the calendar', ['2020-04-31', '31 Jun 2024']],
        ['no day of this year', ['Feb 30', 'Jun 45', '29 Feb', 'Feb 29']],
        ['a month with no day apart from it', ['MAR1', '1MAR', 'JUN24', 'SEP-12', 'Jun-24', 'Jun/24', 'Jun', '12Dec3']],
        ['a day or a month in other words', ['15 juni 2024', 'Sat 15 Jun 2024', '15th June 2024', '15 Jun. 2024']],
        ['a year of one or three digits', ['12 Dec 3', '15 Jun 024', '2024 Jun 015 x']],
        ['a year before 1900', ['15 Jun 1850', '1850-06-15', '1899-12-31', '0024-01-05', 'June 1024']],
        ['a code that ends or starts as a date', ['1234-5-6', '0815-1-2', 'DEC1000', '12DEC1000']],
        ['no time of a day', ['1:60', '13:00 PM', '25:00 PM', '2020-01-01 24:00', '2020-01-01 1:60', '4:5:6']],
        ['more digits than a number keeps', ['4111111111111111', '110101199010078888', '0000000000000007']],
        ['half of a time', ['2020-01-01 AM', '2020/1/1PM', '15 Jun 2024 14']],
    ])('stays text: %s', (_what, texts) => {
        expect(texts.map((typed) => parseCellInput(typed, 2026))).toEqual(texts.map((value) => ({ value })));
    });

    test('a long run of digits loses the spaces around it, as a number does', () => {
        expect(parseCellInput(' 4111111111111111 ')).toEqual({ value: '4111111111111111' });
    });

    // The format mirrors the text, so what is shown reads back as the same date.
    test.each([
        ['2020-02-29', 43890, 'yyyy-MM-dd', '2020-02-29'],
        ['2020/1/5', 43835, 'yyyy-MM-dd', '2020-01-05'],
        ['1900-01-15', 16, 'yyyy-MM-dd', '1900-01-15'],
        ['1900-01-01', 2, 'yyyy-MM-dd', '1900-01-01'],
        ['15 Jun 2024', 45458, 'd MMM yyyy', '15 Jun 2024'],
        ['5 JUNE 2024', 45448, 'd MMMM yyyy', '5 June 2024'],
        ['05-jun-24', 45448, 'dd-MMM-yy', '05-Jun-24'],
        ['15/Jun/2024', 45458, 'd/MMM/yyyy', '15/Jun/2024'],
        ['15Jun2024', 45458, 'dMMMyyyy', '15Jun2024'],
        ['Jun 15, 2024', 45458, 'MMM d, yyyy', 'Jun 15, 2024'],
        ['June 15 2024', 45458, 'MMMM d yyyy', 'June 15 2024'],
        ['2024 Jun 05', 45448, 'yyyy MMM dd', '2024 Jun 05'],
        ['2024-Jun-15', 45458, 'yyyy-MMM-d', '2024-Jun-15'],
        ['June 2024', 45444, 'MMMM yyyy', 'June 2024'],
        ['DEC-2024', 45627, 'MMM-yyyy', 'Dec-2024'],
        ['15 June', 46188, 'd MMMM', '15 June'],
        ['15-Jun', 46188, 'd-MMM', '15-Jun'],
        ['May 5', 46147, 'MMM d', 'May 5'],
        ['2020-01-05 1:30PM', 43835.5625, 'yyyy-MM-dd h:mm AM/PM', '2020-01-05 1:30 PM'],
        ['2020-1-5 1:30:05', 43835.06255787037, 'yyyy-MM-dd h:mm:ss', '2020-01-05 1:30:05'],
        ['15 Jun 2024 14:30', 45458 + 14.5 / 24, 'd MMM yyyy h:mm', '15 Jun 2024 14:30'],
        ['15 Jun 14:30', 46188 + 14.5 / 24, 'd MMM h:mm', '15 Jun 14:30'],
        ['13:45', 0.5729166666666666, 'h:mm', '13:45'],
        ['1:45:30 pm', 0.5732638888888889, 'h:mm:ss AM/PM', '1:45:30 PM'],
        ['12:15 AM', 0.010416666666666666, 'h:mm AM/PM', '12:15 AM'],
        ['24:00', 1, '[h]:mm', '24:00'],
        ['100:30', 100.5 / 24, '[h]:mm', '100:30'],
        ['40:00:00', 40 / 24, '[h]:mm:ss', '40:00:00'],
    ] as const)('%p is the date or time %p in the format %p, shown as %p', (typed, value, fa, shown) => {
        const read = parseCellInput(typed, 2026);
        expect(read).toEqual({ value, fa });
        expect(numberDisplay(read.value, fa)).toBe(shown);
        expect(parseCellInput(shown, 2026).value).toBe(value);
    });

    test('a day February has not in a year is text in any year', () => {
        expect(parseCellInput('Feb 29', 2028)).toEqual({ value: 46812, fa: 'MMM d' });
        // The engine reads both as the first of the month, in 2029 and in 1930.
        expect([parseCellInput('Feb 29', 2029), parseCellInput('Feb 30', 1930)]).toEqual([
            { value: 'Feb 29' },
            { value: 'Feb 30' },
        ]);
    });

    test('a date without a year is text where no year is given', () => {
        expect([parseCellInput('15 June'), parseCellInput('15 June 14:30')]).toEqual([
            { value: '15 June' },
            { value: '15 June 14:30' },
        ]);
    });

    test('an amount, a date and a time are the number a formula reads in the same text', () => {
        const amounts = ['€1,234.56', '(£5)', '5 ₺', '12.5%', '1,000'];
        const dates = ['15 Jun 24', 'June 2024', '2024-06-15 9:05', '100:30', '1900-01-01'];
        expect(amounts.map((typed): unknown => parseCellInput(typed).value)).toEqual(amounts.map(parseNumber));
        expect(dates.map((typed): unknown => parseCellInput(typed).value)).toEqual(
            dates.map((typed) => parseDateTime(typed)),
        );
    });

    test('a no-break space, as copied web text has it, is a space', () => {
        const spaced = [0xa0, 0x202f].map((code) => String.fromCharCode(code));
        expect(spaced.map((space) => parseCellInput(`5${space}€`))).toEqual([
            { value: 5, fa: '#,##0.00 €' },
            { value: 5, fa: '#,##0.00 €' },
        ]);
        expect(spaced.map((space) => parseCellInput(`15${space}Jun${space}2024`).fa)).toEqual([
            'd MMM yyyy',
            'd MMM yyyy',
        ]);
        expect(spaced.map((space) => parseCellInput(`5${space}EUR`).value)).toEqual(spaced.map((s) => `5${s}EUR`));
    });
});

describe('engine/format — formatAfter, the format a cell has once a number is typed into it', () => {
    test.each([
        ['General', '€#,##0.00', '€#,##0.00'],
        ['General', undefined, 'General'],
        // Of one kind the cell's own format stays, but for another currency.
        ['0.00', '€#,##0.00', '0.00'],
        ['0.00', '#,##0', '0.00'],
        ['€#,##0', '€#,##0.00', '€#,##0'],
        ['€#,##0', undefined, '€#,##0'],
        ['£#,##0.00', '€#,##0.00', '€#,##0.00'],
        ['[$€-2] #,##0', '€#,##0.00', '[$€-2] #,##0'],
        ['[$€-2] #,##0', '$#,##0.00', '$#,##0.00'],
        ['[$-409]0.00', '$#,##0.00', '[$-409]0.00'],
        ['#,##0.00 [$zł]', '€#,##0.00', '€#,##0.00'],
        // Letters in quotes are text beside a number, which names no currency.
        ['#,##0.00"zł"', '€#,##0.00', '#,##0.00"zł"'],
        ['0.00%', '0%', '0.00%'],
        ['dd/MM/yyyy', 'yyyy-MM-dd h:mm', 'dd/MM/yyyy'],
        ['HH:mm:ss', 'h:mm AM/PM', 'HH:mm:ss'],
        // Hours past a day do not show in a time of day.
        ['h:mm', '[h]:mm', '[h]:mm'],
        ['[h]:mm:ss', '[h]:mm', '[h]:mm:ss'],
        ['[mm]:ss', '[h]:mm', '[mm]:ss'],
        ['[h]:mm', 'h:mm', '[h]:mm'],
        // Another kind takes the cell, but a plain amount in a percent.
        ['0.00', '0%', '0%'],
        ['€#,##0.00', 'yyyy-MM-dd', 'yyyy-MM-dd'],
        ['dd/MM/yyyy', 'h:mm', 'h:mm'],
        ['h:mm', 'yyyy-MM-dd', 'yyyy-MM-dd'],
        ['dd/MM/yyyy', '#,##0', '#,##0'],
        ['0%', '€#,##0.00', '€#,##0.00'],
        ['0%', '#,##0', '0%'],
        ['0%', undefined, '0%'],
        ['dd/MM/yyyy', undefined, 'General'],
        ['[h]:mm', undefined, 'General'],
    ])('%p, typed over with %p, is %p', (held, brought, after) => {
        expect(formatAfter(held, brought)).toBe(after);
    });
});
