import { describe, expect, test } from 'bun:test';
import { numberDisplay } from '@workspace/formula/format';
import { cellWrapsText, is_date, numberText, parseCellInput, valueShowEs, wrapsText } from '../../engine/format';
import type { CellMatrix } from '../../engine/types';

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

describe('engine/format — is_date', () => {
    test('detects date format strings', () => {
        expect(is_date('yyyy-MM-dd')).toBe(true);
        expect(is_date('m/d/yy')).toBe(true);
        expect(is_date('hh:mm:ss')).toBe(true);
    });

    test('returns false for non-date format strings', () => {
        expect(is_date('General')).toBe(false);
        expect(is_date('0.00')).toBe(false);
        expect(is_date('#,##0')).toBe(false);
    });

    // Numeric input is Excel's built-in format code id (e.g. 14 = m/d/yyyy).
    // Callers resolve numeric codes via explicit id checks (see state/modules/toolbar.ts).
    test('returns false for numeric format codes', () => {
        expect(is_date(14)).toBe(false);
        expect(is_date(0)).toBe(false);
    });
});

describe('engine/format — valueShowEs', () => {
    test('returns the v value when m is null', () => {
        const d: CellMatrix = [[{ v: 42, ct: { t: 'n', fa: 'General' } }]];
        expect(valueShowEs(0, 0, d)).toBe(42);
    });

    test('returns v value when m is numeric (not a percentage)', () => {
        const d: CellMatrix = [[{ v: 100, m: '100', ct: { t: 'n', fa: 'General' } }]];
        expect(valueShowEs(0, 0, d)).toBe(100);
    });

    test('returns m value when cell is a date type', () => {
        // For date cells the formatted display string (m) should be returned
        const d: CellMatrix = [[{ v: 44927, m: '2023-01-01', ct: { t: 'd', fa: 'yyyy-MM-dd' } }]];
        expect(valueShowEs(0, 0, d)).toBe('2023-01-01');
    });

    test('returns m value when cell is a boolean type', () => {
        const d: CellMatrix = [[{ v: true, m: 'TRUE', ct: { t: 'b', fa: 'General' } }]];
        expect(valueShowEs(0, 0, d)).toBe('TRUE');
    });

    test('returns null for empty cell', () => {
        const d: CellMatrix = [[null]];
        expect(valueShowEs(0, 0, d)).toBeNull();
    });
});

// The painter reads a value with no type beside it. An old cell wraps by the same rule, and its type marks a number
// it holds as a string.
describe('engine/format — wrapsText', () => {
    test('wrap breaks any value but a number', () => {
        expect([wrapsText('2', 'a b'), wrapsText('2', true), wrapsText('2', null)]).toEqual([true, true, true]);
        expect([wrapsText('2', 45_000), wrapsText('1', 'a b'), wrapsText(undefined, 'a b')]).toEqual([
            false,
            false,
            false,
        ]);
    });

    test('an old cell wraps by its value, and a number held as a string under a number type does not', () => {
        expect(cellWrapsText({ v: 'a b', m: 'a b', ct: { fa: 'General', t: 'g' }, f: '="a b"', tb: '2' })).toBe(true);
        expect(cellWrapsText({ v: 28_254.75, ct: { fa: 'General', t: 'g' }, f: '=A2*3', tb: '2' })).toBe(false);
        expect(cellWrapsText({ v: '28254.75', ct: { fa: 'General', t: 'n' }, tb: '2' })).toBe(false);
        expect(cellWrapsText({ v: 'a b', tb: '1' })).toBe(false);
    });
});
