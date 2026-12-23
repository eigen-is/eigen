import { describe, expect, test } from 'bun:test';
import { numberDisplay } from '@workspace/formula/format';
import { parseNumber } from '@workspace/formula/text';
import { formatAfter, numberText, parseCellInput, wrapsText } from '../../engine/format';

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

// A typed text, the value it is, the number format it brings and what a General cell then shows.
describe('engine/format — parseCellInput', () => {
    test.each([
        ['42', 42, undefined, '42'],
        ['+5', 5, undefined, '5'],
        ['007', 7, undefined, '7'],
        ['3.14', 3.14, undefined, '3.14'],
        ['.5', 0.5, undefined, '0.5'],
        ['1.', 1, undefined, '1'],
        ['1.5 ', 1.5, undefined, '1.5'],
        ['1.5e3', 1500, undefined, '1500'],
        ['1234567890.123457', 1234567890.123457, undefined, '1234567890'],
        ['1.23456789e12', 1234567890000, '#0.00000E+00', '1.23457E+12'],
        ['1.5e12', 1500000000000, '#0.0E+00', '1.5E+12'],
        ['1e12', 1000000000000, '#0.E+00', '1.E+12'],
        ['1,000', 1000, '#,##0', '1,000'],
        ['1,000,000.50', 1000000.5, '#,##0.00', '1,000,000.50'],
        ['-1,000.5', -1000.5, '#,##0.0', '-1,000.5'],
        ['25%', 0.25, '0%', '25%'],
        ['12.5%', 0.125, '0.0%', '12.5%'],
        ['1.%', 0.01, '0%', '1%'],
        ['1,234%', 12.34, '#,##0%', '1,234%'],
        ['€5', 5, '€#,##0.00', '€5.00'],
        ['€ 5', 5, '€#,##0.00', '€5.00'],
        ['$1,234.5', 1234.5, '$#,##0.00', '$1,234.50'],
        ['£5.123', 5.123, '£#,##0.00', '£5.12'],
        ['₹5', 5, '₹#,##0.00', '₹5.00'],
        ['€.5', 0.5, '€#,##0.00', '€0.50'],
        ['5€', 5, '#,##0.00€', '5.00€'],
        ['5 €', 5, '#,##0.00 €', '5.00 €'],
        ['-€5', -5, '€#,##0.00', '-€5.00'],
        ['- €5', -5, '€#,##0.00', '-€5.00'],
        ['€-5', -5, '€#,##0.00', '-€5.00'],
        ['(5)', -5, undefined, '-5'],
        ['(1,234.50)', -1234.5, '#,##0.00', '-1,234.50'],
        ['(€5)', -5, '€#,##0.00', '-€5.00'],
        ['(5 €)', -5, '#,##0.00 €', '-5.00 €'],
        ['(5%)', -0.05, '0%', '-5%'],
        ['€5%', 0.05, '0%', '5%'],
        ['true', true, undefined, 'TRUE'],
        ['FALSE', false, undefined, 'FALSE'],
        ['2020-02-29', 43890, 'yyyy-MM-dd', '2020-02-29'],
        ['2020-01-05 1:30 PM', 43835.5625, 'yyyy-MM-dd h:mm AM/PM', '2020-01-05 1:30 PM'],
        ['2020-1-5 1:30:05', 43835.06255787037, 'yyyy-MM-dd h:mm:ss', '2020-01-05 1:30:05'],
        ['2020-01-05 1:30PM', 43835.5625, 'yyyy-MM-dd h:mm AM/PM', '2020-01-05 1:30 PM'],
        ['2020/1/5 13:30', 43835.5625, 'yyyy-MM-dd h:mm', '2020-01-05 13:30'],
        ['13:45', 0.5729166666666666, 'h:mm', '13:45'],
        ['9:30:05', 0.39589120370370373, 'h:mm:ss', '9:30:05'],
        ['1:45:30 pm', 0.5732638888888889, 'h:mm:ss AM/PM', '1:45:30 PM'],
        ['12:15 AM', 0.010416666666666666, 'h:mm AM/PM', '12:15 AM'],
    ] as const)('%p is %p in the format %p, shown as %p', (typed, value, fa, shown) => {
        const read = parseCellInput(typed);
        expect(read).toEqual({ value, fa });
        expect(numberDisplay(read.value, fa)).toBe(shown);
    });

    test.each([
        ['words', ['', 'hello world', 'Infinity', '0x10', '1e999', "'00123", '#DIV/0!', '.', '5k']],
        ['broken numbers', ['1,0000', '1,000x50', '1,23%', 'a,000.5', '1.-5', '1e3.5', '1.2.3', '1 2', '(-5)', '٥']],
        ['a comma for decimals', ['1,5', '€12,50', '€1.234,56', '5,50 €']],
        ['a currency by its letters, or twice', ['5 EUR', 'EUR 5', 'kr 5', '£1k', '$5$', '€']],
        ['ratios, fractions and codes', ['16:9', '9:5', '1/2', '1 1/2', '1/2024', '1-2-3', '5/1/2026', '4 PM']],
        ['no day of the calendar', ['2020-00-05', '2020-04-31', '2019-02-29']],
        ['no time of a day', ['1:60', '13:00 PM', '2020-01-01 24:00', '2020-01-01 1:60', '2020-01-01 13:00 PM']],
        ['half of a time', ['2020-01-01 AM', '2020/1/1PM']],
        ['a resident ID', ['110101199003078888']],
    ])('stays text: %s', (_what, texts) => {
        expect(texts.map((typed) => parseCellInput(typed))).toEqual(texts.map((value) => ({ value })));
    });

    test('an amount is the number a formula reads in the same text', () => {
        const amounts = ['€1,234.56', '(£5)', '5 ₺', '12.5%', '1,000'];
        expect(amounts.map((typed): unknown => parseCellInput(typed).value)).toEqual(amounts.map(parseNumber));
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
        ['0.00%', '0%', '0.00%'],
        ['dd/MM/yyyy', 'yyyy-MM-dd h:mm', 'dd/MM/yyyy'],
        ['HH:mm:ss', 'h:mm AM/PM', 'HH:mm:ss'],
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
