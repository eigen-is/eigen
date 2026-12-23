import { describe, expect, test } from 'bun:test';
import { numberDisplay, numberFormatError } from '../../format';
import { valueAsText } from '../../format/number-display';
import { ERRORS, errorOf } from '../../values/errors';
import { seeded, typedDecimal } from './typed-decimal';

// The law of the display: whatever numberDisplay answers without numfmt, numfmt answers too, string for string.
// TEXT's valueAsText is numfmt itself, so it is the reference. A boolean goes through numfmt as its text.

// The formats of the corpus files, then the shapes numberDisplay answers itself and their near kin it must not.
const CORPUS = [
    'General',
    '0.0',
    '0',
    '0.000',
    '0%',
    '0.00',
    '0.00%',
    '0.00000',
    '0.00_ ',
    '0_ ',
    'MM-dd-yy',
    '0.0000',
    '0.0_ ',
    '0_ ;[Red]\\-0\\ ',
    'M/d/yy;@',
    'hh:mm:ss',
    'd-MMM',
    'd-MMM-yy',
    '0.00E+00',
    '0.0%',
    '#,##0',
    '# ?/?',
    '"$"#,##0.00',
    '@',
    ';;;',
    '[$€-2] #,##0.00;[Red]-[$€-2] #,##0.00',
    '_-* #,##0.0_-;\\-* #,##0.0_-;_-* "-"??_-;_-@_-',
    '_-* #,##0_-;\\-* #,##0_-;_-* "-"??_-;_-@_-',
    'yyyy-mm-dd',
    'yyyy-mm-dd hh:mm',
];
const SHAPES = [
    '#,##0.00',
    '#,##0.0',
    '#,##0.000',
    '#,##0%',
    '#,##0.00%',
    '0.000%',
    '0.000000000',
    '0.0000000000000000',
    '0.',
    '0.%',
    '#,##0.',
    '#,##',
    '#,#0',
    '#,#00',
    '#,##00',
    '00',
    '00.00',
    '0.0#',
    '0.00%%',
    '0.00 ',
    ' 0.00',
    '0.00;-0.00',
    '0.00;@',
    '[Red]0.00',
    '[>100]0.00',
    '"lit"',
    'general',
    '',
];
const FORMATS = [...CORPUS, ...SHAPES];

const random = seeded(20261122);

function draw(): number {
    const sign = random() < 0.3 ? -1 : 1;
    const kind = Math.floor(random() * 6);
    if (kind === 0) return sign * Math.floor(random() * 10 ** Math.floor(random() * 16));
    if (kind === 1) return Number(typedDecimal(random, Math.floor(random() * 10)).typed);
    if (kind === 2) {
        const half = Math.floor(random() * 10 ** (1 + Math.floor(random() * 9))) + 0.5;
        return (sign * half) / 10 ** Math.floor(random() * 6);
    }
    if (kind === 3) return sign * random() * 10 ** (Math.floor(random() * 40) - 20);
    if (kind === 4) return Math.floor(random() * 2958466) + Math.floor(random() * 86400) / 86400;
    return sign * random() * 10 ** (Math.floor(random() * 628) - 320);
}

const EDGES = [
    0,
    -0,
    1,
    -1,
    0.5,
    -0.5,
    0.005,
    -0.005,
    1.005,
    0.125,
    0.0001,
    0.00009999999999999999,
    0.001234567891,
    0.1 + 0.2,
    -0.1 - 0.2,
    1e-5,
    1.5e-10,
    5e-324,
    -5e-324,
    1e-310,
    2 ** 31,
    -(2 ** 31),
    2 ** 31 - 1,
    2 ** 53,
    2 ** 53 + 2,
    99999999999,
    -99999999999,
    99999999999.5,
    1e11,
    -1e11,
    1e11 + 1,
    9999999999.5,
    12345678901.5,
    1234567890.25,
    123456789012,
    1e15,
    1e21,
    -1e21,
    1e300,
    Number.MAX_VALUE,
    -Number.MAX_VALUE,
    Number.MIN_VALUE,
    12345678901234.5,
    1000000000000005,
    74.945,
    260.405,
    0.01005,
    0.285,
    45000.999995,
    2958465.99999,
    2958466,
    -693593,
    1 / 3,
    2 / 3,
    9.9999999995,
    9.99999999949,
    0.99999999995,
    0.9999999999,
    0.099999999995,
    0.00099999999995,
    99.999999999,
    999999999.95,
    9999999999.4,
    9999999999.6,
    -9.9999999995,
    0.0001000000000001,
    0.00009999999995,
    9999999999.99999,
    -9999999999.999998,
    999999999.9999999,
    99999.99999999999,
    1.004999999999997,
    -1.004999999999997,
    1234567890123.455,
    99999999999.4,
    99999999999.7,
    -99999999999.99995,
];

const NUMBERS = [...EDGES, ...Array.from({ length: 4000 }, draw)];
const TEXTS = ['', 'abc', '12', '-3.5', 'a;b', '@', ' padded ', 'TRUE', '#N/A', 'ünïcödé'];

// A format numfmt refuses shows General. TEXT has no answer for a number numfmt writes with an e+, and only a
// fraction of 1E+22 or more is one: the law skips those few.
function reference(value: number | string, fa: string): string | null {
    if (numberFormatError(value, fa) !== null) return valueAsText(value, 'General');
    return valueAsText(value, fa);
}

describe('a fast answer is the general answer', () => {
    test.each(FORMATS)('every number under %p', (fa) => {
        const told = NUMBERS.filter((value) => reference(value, fa) !== null);
        expect(told.length).toBeGreaterThan(NUMBERS.length * 0.9);
        const wrong = told.filter((value) => numberDisplay(value, fa) !== reference(value, fa));
        expect(wrong.map((value) => [value, numberDisplay(value, fa), reference(value, fa)])).toEqual([]);
    });

    test.each(FORMATS)('every text, boolean and error under %p', (fa) => {
        const pairs = [
            ...TEXTS.map((text) => [text, text] as const),
            [true, 'TRUE'] as const,
            [false, 'FALSE'] as const,
            ...[...ERRORS, errorOf('#FOO!')].map((error) => [error, error.text] as const),
        ];
        const wrong = pairs.filter(([value, text]) => numberDisplay(value, fa) !== reference(text, fa));
        expect(wrong.map(([value, text]) => [text, numberDisplay(value, fa), reference(text, fa)])).toEqual([]);
        expect([numberDisplay(null, fa), numberDisplay(undefined, fa)]).toEqual(['', '']);
    });

    test('a malformed format shows General', () => {
        for (const value of [...EDGES, 'abc', true]) {
            expect(numberDisplay(value, '0.00"')).toBe(numberDisplay(value, 'General'));
            expect(numberDisplay(value, '[')).toBe(numberDisplay(value, 'General'));
        }
    });
});
