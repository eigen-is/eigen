import { describe, expect, test } from 'bun:test';
import { numberDisplay } from '@workspace/formula/format';
import { numberText, parseCellInput, wrapsText } from '../../engine/format';
import type { CellType } from '../../engine/types';

describe('engine/format — date serials', () => {
    test('converts a date string to an Excel serial number', () => {
        const [m, ct, v] = parseCellInput('2023-01-01');
        expect(m).toBe('2023-01-01');
        expect(ct.t).toBe('d');
        expect(v).toBe(44927);
    });

    test("a typed date shows as the grid shows its serial, on Google's day line", () => {
        const [m, ct, v] = parseCellInput('1900-01-15');
        expect(v).toBe(15);
        expect(m).toBe(numberDisplay(v, ct.fa));
        expect(m).toBe('1900-01-14');
    });

    test('serial for 1900-01-01 is 1', () => {
        const [, ct, v] = parseCellInput('1900-01-01');
        expect(ct.t).toBe('d');
        expect(v).toBe(1);
    });
});

describe('engine/format — parseCellInput', () => {
    test('infers plain integer as numeric General format', () => {
        const result = parseCellInput(42);
        expect(result).not.toBeNull();
        const [m, ct, v] = result!;
        expect(m).toBe('42');
        expect(ct.fa).toBe('General');
        expect(ct.t).toBe('n');
        expect(v).toBe(42);
    });

    test('infers decimal number with correct fixed-point format', () => {
        const result = parseCellInput(3.14);
        expect(result).not.toBeNull();
        const [, ct, v] = result!;
        expect(ct.fa).toBe('0.00');
        expect(ct.t).toBe('n');
        expect(typeof v).toBe('number');
    });

    test('infers monetary string (comma-formatted) as numeric', () => {
        const result = parseCellInput('1,234.56');
        expect(result).not.toBeNull();
        const [m, ct, v] = result!;
        expect(m).toBe('1,234.56');
        expect(ct.t).toBe('n');
        expect(ct.fa).toContain('#,##0');
        expect(v).toBe(1234.56);
    });

    test('keeps the decimals of a one-group monetary string', () => {
        expect(parseCellInput('1,000.50')).toEqual(['1,000.50', { fa: '#,##0.00', t: 'n' }, 1000.5]);
        expect(parseCellInput('-1,000.50')).toEqual(['-1,000.50', { fa: '#,##0.00', t: 'n' }, -1000.5]);
        expect(parseCellInput('1,000.5')).toEqual(['1,000.5', { fa: '#,##0.0', t: 'n' }, 1000.5]);
    });

    test('two-group monetary strings keep their decimals as well', () => {
        expect(parseCellInput('1,000,000.50')).toEqual(['1,000,000.50', { fa: '#,##0.00', t: 'n' }, 1000000.5]);
    });

    test('monetary string without decimals stays an integer', () => {
        expect(parseCellInput('1,000')).toEqual(['1,000', { fa: '#,##0', t: 'n' }, 1000]);
        expect(parseCellInput('12,345')).toEqual(['12,345', { fa: '#,##0', t: 'n' }, 12345]);
    });

    test('a thousands group followed by junk stays text', () => {
        const result = parseCellInput('1,000x50');
        expect(result).not.toBeNull();
        const [m, ct, v] = result!;
        expect(m).toBe('1,000x50');
        expect(ct.t).toBe('g');
        expect(v).toBe('1,000x50');
    });

    test('Infinity stays text — Excel has no infinite number literal', () => {
        const result = parseCellInput('Infinity');
        expect(result).not.toBeNull();
        const [m, ct, v] = result!;
        expect(m).toBe('Infinity');
        expect(ct.t).toBe('g');
        expect(v).toBe('Infinity');
    });

    test('a hex literal stays text instead of being parsed down to its prefix', () => {
        const result = parseCellInput('0x10');
        expect(result).not.toBeNull();
        const [m, ct, v] = result!;
        expect(m).toBe('0x10');
        expect(ct.t).toBe('g');
        expect(v).toBe('0x10');
    });

    test('infers TRUE boolean string', () => {
        const result = parseCellInput('TRUE');
        expect(result).not.toBeNull();
        const [m, ct, v] = result!;
        expect(m).toBe('TRUE');
        expect(ct.t).toBe('b');
        expect(v).toBe(true);
    });

    test('infers FALSE boolean string', () => {
        const result = parseCellInput('FALSE');
        expect(result).not.toBeNull();
        const [m, ct, v] = result!;
        expect(m).toBe('FALSE');
        expect(ct.t).toBe('b');
        expect(v).toBe(false);
    });

    test('infers string prefixed with apostrophe as text', () => {
        const result = parseCellInput("'hello");
        expect(result).not.toBeNull();
        const [m, ct] = result!;
        expect(m).toBe('hello');
        expect(ct.fa).toBe('@');
        expect(ct.t).toBe('s');
    });

    test('infers percentage string', () => {
        const result = parseCellInput('25%');
        expect(result).not.toBeNull();
        const [, ct] = result!;
        expect(ct.t).toBe('n');
        expect(ct.fa).toContain('%');
    });

    test('infers error value as error type', () => {
        const result = parseCellInput('#DIV/0!');
        expect(result).not.toBeNull();
        const [m, ct] = result!;
        expect(m).toBe('#DIV/0!');
        expect(ct.t).toBe('e');
    });

    test('plain text string becomes general/string type', () => {
        const result = parseCellInput('hello world');
        expect(result).not.toBeNull();
        const [m, ct] = result!;
        expect(m).toBe('hello world');
        // Non-date, non-number text → general "g" type
        expect(ct.t).toBe('g');
    });
});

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

// Rows of the differential that read typed input against the code before its cleanup, and the cases it found: an
// impossible date or time and a decimal with junk stay text, as in Excel, and no input gives a non-finite number.
describe('engine/format — parseCellInput, typed input as Excel reads it', () => {
    const rows: [string, string, CellType, string | number | boolean][] = [
        ['2020-00-00', '2020-00-00', { fa: 'General', t: 'g' }, '2020-00-00'],
        ['2020-01-01 13:00 PM', '2020-01-01 13:00 PM', { fa: 'General', t: 'g' }, '2020-01-01 13:00 PM'],
        ['2020-00-05', '2020-00-05', { fa: 'General', t: 'g' }, '2020-00-05'],
        ['2020-04-31', '2020-04-31', { fa: 'General', t: 'g' }, '2020-04-31'],
        ['2020-01-01 24:00', '2020-01-01 24:00', { fa: 'General', t: 'g' }, '2020-01-01 24:00'],
        ['2020-01-01 1:60', '2020-01-01 1:60', { fa: 'General', t: 'g' }, '2020-01-01 1:60'],
        ['2019-02-29', '2019-02-29', { fa: 'General', t: 'g' }, '2019-02-29'],
        ['2020-02-29', '2020-02-29', { fa: 'yyyy-MM-dd', t: 'd' }, 43890],
        ['2020-01-05 1:30 PM', '2020-01-05 1:30 PM', { fa: 'yyyy-MM-dd h:mm AM/PM', t: 'd' }, 43835.5625],
        ['2020-1-5 1:30:05', '2020-01-05 1:30:05', { fa: 'yyyy-MM-dd h:mm:ss', t: 'd' }, 43835.06255787037],
        [
            '2020-01-05 1:30:05 PM',
            '2020-01-05 1:30:05 PM',
            { fa: 'yyyy-MM-dd h:mm:ss AM/PM', t: 'd' },
            43835.56255787037,
        ],
        ['2020-01-05 1:30PM', '2020-01-05 1:30 PM', { fa: 'yyyy-MM-dd h:mm AM/PM', t: 'd' }, 43835.5625],
        ['2020/1/5 13:30', '2020-01-05 13:30', { fa: 'yyyy-MM-dd h:mm', t: 'd' }, 43835.5625],
        ['2020-01-02 9:05', '2020-01-02 9:05', { fa: 'yyyy-MM-dd h:mm', t: 'd' }, 43832.37847222222],
        ['2020-01-01 AM', '2020-01-01 AM', { fa: 'General', t: 'g' }, '2020-01-01 AM'],
        ['2020/1/1PM', '2020/1/1PM', { fa: 'General', t: 'g' }, '2020/1/1PM'],
        ['13:45', '13:45', { fa: 'h:mm', t: 'd' }, 0.5729166666666666],
        ['9:30', '9:30', { fa: 'h:mm', t: 'd' }, 0.3958333333333333],
        ['9:30:05', '9:30:05', { fa: 'h:mm:ss', t: 'd' }, 0.39589120370370373],
        ['1:45:30 pm', '1:45:30 PM', { fa: 'h:mm:ss AM/PM', t: 'd' }, 0.5732638888888889],
        ['12:15 AM', '12:15 AM', { fa: 'h:mm AM/PM', t: 'd' }, 0.010416666666666666],
        ['24:00', '24:00', { fa: 'General', t: 'g' }, '24:00'],
        ['13:00 PM', '13:00 PM', { fa: 'General', t: 'g' }, '13:00 PM'],
        ['1:60', '1:60', { fa: 'General', t: 'g' }, '1:60'],
        ['a,000.5', 'a,000.5', { fa: 'General', t: 'g' }, 'a,000.5'],
        ['1,000.abc', '1,000.abc', { fa: 'General', t: 'g' }, '1,000.abc'],
        ['1.-5', '1.-5', { fa: 'General', t: 'g' }, '1.-5'],
        ['0x1.5', '0x1.5', { fa: 'General', t: 'g' }, '0x1.5'],
        ['1e3.5', '1e3.5', { fa: 'General', t: 'g' }, '1e3.5'],
        ['1.2.3', '1.2.3', { fa: 'General', t: 'g' }, '1.2.3'],
        ['.', '.', { fa: 'General', t: 'g' }, '.'],
        ['.5', '0.5', { fa: '0.0', t: 'n' }, 0.5],
        ['-.5', '-0.5', { fa: '0.0', t: 'n' }, -0.5],
        ['1.', '1', { fa: '0', t: 'n' }, 1],
        ['1.5 ', '1.5', { fa: '0.0', t: 'n' }, 1.5],
        ['1,000,000', '1,000,000', { fa: '#,##0', t: 'n' }, 1000000],
        ['1,000.555', '1,000.555', { fa: '#,##0.000', t: 'n' }, 1000.555],
        ['1,0000', '1,0000', { fa: 'General', t: 'g' }, '1,0000'],
        ['1,000x50', '1,000x50', { fa: 'General', t: 'g' }, '1,000x50'],
        ['1,234%', '1,234%', { fa: '#,##0%', t: 'n' }, 12.34],
        ['1,23%', '1,23%', { fa: '@', t: 's' }, '1,23%'],
        ['1,2345%', '1,2345%', { fa: '@', t: 's' }, '1,2345%'],
        ['1.%', '1%', { fa: '0%', t: 'n' }, 0.01],
        ['12.5%', '12.5%', { fa: '0.0%', t: 'n' }, 0.125],
        ['1.5e3', '1500', { fa: 'General', t: 'n' }, 1500],
        ['1.23456789e12', '1.23457E+12', { fa: '#0.00000E+00', t: 'n' }, 1234567890000],
        ['1.5e12', '1.5E+12', { fa: '#0.0E+00', t: 'n' }, 1500000000000],
        ['1e12', '1.E+12', { fa: '#0.E+00', t: 'n' }, 1000000000000],
        ['#FIELD!', '#FIELD!', { fa: 'General', t: 'e' }, '#FIELD!'],
        ['#SPILL!', '#SPILL!', { fa: 'General', t: 'e' }, '#SPILL!'],
        ['110101199003078888', '110101199003078888', { fa: '@', t: 's' }, '110101199003078888'],
        ["'00123", '00123', { fa: '@', t: 's' }, "'00123"],
    ];
    test.each(rows)('%p', (typed, shown, type, value) => {
        expect(parseCellInput(typed)).toEqual([shown, type, value]);
    });
});
