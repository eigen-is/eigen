import { describe, expect, test } from 'bun:test';
import { parseDateTime, parseNumber } from '../../values/parse-number';

const taken = (cases: [string, number][]) => {
    for (const [text, value] of cases) expect([text, parseNumber(text)]).toEqual([text, value]);
};
const refused = (texts: string[]) => {
    for (const text of texts) expect([text, parseNumber(text)]).toEqual([text, undefined]);
};

describe('plain numbers', () => {
    test("the oracle's forms", () => {
        taken([
            ['1', 1],
            ['7', 7],
            ['1e3', 1000],
            [' 1 ', 1],
            ['.5', 0.5],
            ['5.', 5],
            ['1e-5', 0.00001],
            ['1E+3', 1000],
            ['10E3', 10000],
            ['0', 0],
            ['007', 7],
            ['1.5', 1.5],
            ['123456789012', 123456789012],
            ['0.1', 0.1],
            ['2.675', 2.675],
            ['1.7976931348623157e308', 1.79769313486231e308],
            ['1E-307', 1e-307],
            ['1E-308', 0],
            ['1E-309', 0],
            ['2.3E-308', 2.3e-308],
            ['2.2E-308', 0],
            ['-1E-309', 0],
            ['1.5e-30', 1.5e-30],
            ['1e25', 1e25],
        ]);
    });

    test('Excel batch 3: text handed to a function as a number', () => {
        taken([
            ['1', 1],
            ['2', 2],
            ['5', 5],
            ['1e-14', 1e-14],
            ['1E-014', 1e-14],
            ['1E14', 1e14],
            ['100000000000000000000', 1e20],
            ['123456789012345678', 123456789012345000],
            ['0.000000000000123456', 1.23456e-13],
            ['-0.00000000000001', -1e-14],
            ['1E-19', 1e-19],
            ['1E+20', 1e20],
            ['1.5E+25', 1.5e25],
            ['10000000000000000000', 1e19],
            ['0.000000000000000001', 1e-18],
        ]);
        refused(['TRUE', 'true', 'x', '']);
    });

    test('a sign in front, never negative zero', () => {
        refused(['5-', '$5-', '5%-']);
        taken([
            ['-5', -5],
            ['+5', 5],
            ['-1.5e3', -1500],
            ['  -5  ', -5],
        ]);
        expect(Object.is(parseNumber('-0'), 0)).toBe(true);
        expect(Object.is(parseNumber('(0)'), 0)).toBe(true);
    });

    test('digits past the 15th become zeros, as a typed number keeps them', () => {
        taken([
            ['123456789012345678', 123456789012345000],
            ['1234567890123456', 1234567890123450],
            ['1234567890123459', 1234567890123450],
            ['0.1234567890123456789', 0.123456789012345],
            ['0.000123456789012345678', 0.000123456789012345],
            ['1.99999999999999999', 1.99999999999999],
        ]);
    });

    test('what is no number', () => {
        refused([
            '',
            ' ',
            '   ',
            'abc',
            'TRUE',
            'true',
            '1e-320',
            '9.9E-310',
            '1E-400',
            '1.000,5',
            '0x1A',
            '1e',
            '1e+',
            'Infinity',
            '-Infinity',
            'NaN',
        ]);
        refused(['1 2', '.', '-', '+', '--5', '+-5', '5--', '-5-', '1.5.5', '1_000', '1e3.5', '1e1e1', 'e3', '1 e3']);
        // Excel batch 13: spaces may follow the sign.
        taken([
            ['- 23', -23],
            ['-  $5', -5],
        ]);
        refused(['2 3', '5 -', '3 000', ' 5', '5\t', '１２', '1e999', '#N/A', '="1"', "'5"]);
    });
});

describe('thousands separators', () => {
    test('between groups of three', () => {
        taken([
            ['1,000', 1000],
            [' 1,000 ', 1000],
            ['-1,000.5', -1000.5],
            ['123,456.67', 123456.67],
            ['1,234,567', 1234567],
            ['12,345', 12345],
            ['1,000e3', 1000000],
        ]);
    });

    test('anywhere else the text is no number', () => {
        refused(['12,34', '1,00', '1,0000', '1,000,00', ',5', ',500', '1,,000', '1.5,000', '1234,567', '1,000,', '1,']);
    });
});

describe('percent, currency and brackets', () => {
    test('percent', () => {
        taken([
            ['10%', 0.1],
            ['50%', 0.5],
            ['40%', 0.4],
            ['23.123%', 0.23123],
            ['9 %', 0.09],
            ['-5%', -0.05],
            ['1e3%', 10],
        ]);
        refused(['%', '%10', '9%%', '3%22', '10% %']);
    });

    test('a currency sign in front or behind, with or without spaces', () => {
        taken([
            ['$5', 5],
            ['$1,000', 1000],
            ['$ 5', 5],
            ['-$5', -5],
            ['$-5', -5],
            ['23€', 23],
            ['€12', 12],
            ['$5%', 0.05],
            ['5$', 5],
            ['5 $', 5],
            ['1,234.50  €', 1234.5],
            ['£5', 5],
            ['¥5', 5],
            ['₹5', 5],
            ['฿1,000.12', 1000.12],
            ['5 ৳', 5],
            ['5 ₺', 5],
            ['(5 €)', -5],
        ]);
        refused(['$', '$$5', '$5$', '€5 €', '-$-5', '$ ', 'USD 5', '5 EUR', 'kr 5', '£1k', '€1.234,56', '€12,50']);
    });

    test('brackets make a number negative', () => {
        taken([
            ['(5)', -5],
            ['($5)', -5],
            ['(5%)', -0.05],
            ['(1,000.5)', -1000.5],
            [' (5) ', -5],
            ['(5)%', -0.05],
            ['(5) %', -0.05],
        ]);
        refused(['(5%)%', '(5)%%', '5%)']);
        refused(['(5', '5)', '-(5)', '(-5)', '(5)-', '()', '((5))', '( 5 )']);
    });
});

describe('fractions', () => {
    test('a whole number, a space and a fraction', () => {
        taken([
            ['1 1/2', 1.5],
            ['0 1/2', 0.5],
            ['-1 1/2', -1.5],
            ['2 3/4', 2.75],
            ['1  1/2', 1.5],
            ['0 1/3', 1 / 3],
        ]);
    });

    test('a fraction alone is a date that needs the year, and no number here', () => {
        refused(['1/2', '1 2', '1 1/0', '1 1/', '1 /2', '1 1/2/3', '1.5 1/2', '1 1/2%', '1 1 /2']);
    });
});

describe('dates', () => {
    test('year first', () => {
        taken([
            ['2020-01-31', 43861],
            ['2026-01-05', 46027],
            ['2026-1-1', 46023],
            ['2026/01/01', 46023],
            [' 2026-01-01', 46023],
            ['2026-01-01 ', 46023],
            ['1900-02-28', 60],
            ['1900-03-01', 61],
            ['1900-01-01', 2],
            ['2000-02-29', 36585],
            ['9999-12-31', 2958465],
            ['9999-12-30', 2958464],
        ]);
    });

    test('month first, with a two digit year from 1930 to 2029', () => {
        taken([
            ['1/31/2020', 43861],
            ['1/5/2026', 46027],
            ['01/05/2026', 46027],
            ['1-5-2026', 46027],
            ['2/28/1900', 60],
            ['1/1/29', 47119],
            ['1/1/30', 10959],
            ['1/1/00', 36526],
            ['12/31/99', 36525],
            ['1/1/5', 38353],
        ]);
    });

    test('a month by name', () => {
        taken([
            ['5-Jan-2026', 46027],
            ['2-Feb-2026', 46055],
            ['5 Jan 2026', 46027],
            ['5-jan-26', 46027],
            ['5-JANUARY-2026', 46027],
            ['Jan 5, 2026', 46027],
            ['January 5, 2026', 46027],
            ['Jan 2026', 46023],
            ['feb 2024', 45323],
            ['may 1, 2026', 46143],
            ['31-Dec-9999', 2958465],
            ['1 September 2026', 46266],
        ]);
    });

    test('before 1900, as Google reads a typed date: a year from 100 on is the year written', () => {
        taken([
            ['3/15/1512', -141639],
            ['12/31/1899', 1],
            ['12/30/1899', 0],
            ['12/29/1899', -1],
            ['1/1/1800', -36522],
            ['1/1/1000', -328716],
            ['1/1/100', -657434],
            ['1/1/0150', -639172],
            ['1/1/1899', -363],
            ['1512-03-15', -141639],
            ['1512/03/15', -141639],
            ['15 March 1512', -141639],
            ['March 15, 1512', -141639],
            ['15-Mar-1512', -141639],
            ['3/15/1512 13:30', -141638.4375],
            ['3/15/1512 1:30 PM', -141638.4375],
            ['March 15, 1512 1:30 PM', -141638.4375],
            ['3/15/1512 24:00', -141638],
            ['12/29/1899 18:00', -0.25],
            ['12/30/1899 12:00', 0.5],
            ['1/1/0100 12:00', -657433.5],
            ['1/1/0100', -657434],
        ]);
    });

    test('a year under 100 is of this century or the last, however it is written', () => {
        taken([
            ['1/1/0001', 36892],
            ['1/1/1', 36892],
            ['1/1/0000', 36526],
            ['1/1/0099', 36161],
            ['1/1/0050', 18264],
            ['1/5/026', 46027],
            ['1/1/69', 25204],
            ['12/31/0001', 37256],
        ]);
    });

    test('a date the calendar does not have', () => {
        refused(['10000-01-01', '1/1/10000', '1900-01-00', '0/1/2026', '2/29/1900', '1900-02-29', '2/30/1900']);
        refused(['2/29/1800', '3/15/-1']);
        refused(['2025-02-29', '2100-02-29', '2026-13-01', '2026-00-01', '2026-01-00', '2026-01-32', '2026-04-31']);
        refused(['2/30/2026', '13/1/2026', '30/2/2010', '40-2-2023', '31-Feb-2026', 'Feb 30, 2026', '2/29/2026']);
    });

    test('a text that only looks like a date', () => {
        refused(['2026.01.01', '2026-01-01x', '-2026-01-01', '"2026-01-12"', '2026-01-05T13:30', '2026-01/05']);
        refused(['1/5', '5-Jan', 'Jan-26', 'Jan 5', 'Jan', 'Mon 5 Jan 2026', '5-Janu-2026', '5 Jan, 2026']);
        refused(['Jan 20266', 'Jan 026', '2026 1 January', 'JANUARY12026', '2026FEBRUARY30']);
        refused(['1 5 2026', '1/5/20266', 'Jan 5,', 'Jan 5, 26', '1//2026', '2026-01-', '5 Jan, 2026']);
        // Excel batch 13: spaces around a / or a -, Sept, and a month and a year in digits.
        taken([
            ['Sept 5, 2026', 46270],
            ['1 / 2 / 2026', 46024],
            ['4 - Feb - 2026', 46057],
            ['2026 - 1 - 5', 46027],
            ['1/2024', 45292],
            ['July 4, 2026', 46207],
        ]);
        refused(['1 / 2 - 2026', '1 /', '1 / 2 /', 'Sep t 5, 2026']);
    });

    // Google's batch of 2026-12-11, where Excel refuses: a month by name may touch its digits, a year of four
    // digits may come first, and the comma after the day is not needed.
    test('Google: a month by name next to digits, after a year, or without a comma', () => {
        taken([
            ['2026JANUARY1', 46023],
            ['2026JANUARY 1', 46023],
            ['2026january1', 46023],
            ['2026Jan1', 46023],
            ['2026 January 1', 46023],
            ['2026-January-1', 46023],
            ['2026January', 46023],
            ['January2026', 46023],
            ['1January2026', 46023],
            ['January 1 2026', 46023],
            ['Jan 1 2026', 46023],
            ['2026APRIL 1', 46113],
            ['2026JANUARY31', 46053],
            ['Jan 5 2026', 46027],
            ['March 15 2024', 45366],
            ['2024-Mar-15', 45366],
            ['Jan5,2026', 46027],
            ['2024February29', 45351],
            ['1900January1', 2],
            ['1899December31', 1],
        ]);
        refused(['2025February29', '1JANUARY', 'January1', 'Jun2']);
    });

    test('a month by name that touches its digits or follows its year takes only a year of four digits', () => {
        refused(['12Dec3', '26Jan1', '5Jan26', '0026Jan1', '0026January', 'January0026', '1January0026']);
        refused(['2026Jan001', '001January2026']);
    });

    test('a code of letters and digits is no date', () => {
        refused(['INV2024', 'SKU1234', 'item2026', 'abc2026', 'Q12026', 'v2026', 'item42']);
    });
});

describe('times', () => {
    test('hours and minutes, seconds and parts of a second', () => {
        taken([
            ['12:00', 0.5],
            ['13:30', 0.5625],
            ['4:35', 275 / 1440],
            ['04:35', 275 / 1440],
            ['16:35', 995 / 1440],
            ['0:00', 0],
            ['13:30:15', 48615 / 86400],
            ['4:35:00.5', 0.19097800925925926],
            ['4:35:00.999', 0.19098378472222222],
            ['4:5', 245 / 1440],
            ['4 : 35', 275 / 1440],
            ['4 :35', 275 / 1440],
            ['4: 35 PM', 995 / 1440],
            ['1/5/2026 4 : 35', 46027 + 275 / 1440],
        ]);
    });

    test('hours past a day count on', () => {
        taken([
            ['25:30', 1.0625],
            ['24:00', 1],
            ['48:00:00', 2],
            ['12:60', 13 / 24],
            ['12:30:60', 751 / 1440],
            ['23:59:60', 1],
            ['0:75', 75 / 1440],
            ['12:61', 781 / 1440],
            ['23:59:61', 86401 / 86400],
            ['23:59:60.5', 86400.5 / 86400],
        ]);
    });

    test('AM and PM', () => {
        taken([
            ['1:30 PM', 0.5625],
            ['4:35 AM', 275 / 1440],
            ['4:35 Am', 275 / 1440],
            [' 4:35 PM ', 995 / 1440],
            ['4 pm', 16 / 24],
            ['4:5 pm', 965 / 1440],
            ['4:05:20 pm', 57920 / 86400],
            ['12:00 AM', 0],
            ['12:00 PM', 0.5],
            ['12:30 AM', 30 / 1440],
            ['1:30 p', 0.5625],
            ['1:30 a', 90 / 1440],
        ]);
    });

    test('what is no time', () => {
        refused([
            '4:35pm',
            '13:00 PM',
            '4:35 A.M.',
            '0:0:86400',
            ':35',
            '4::35',
            '4:35 PMx',
            '-4:35 AM',
            '4:',
            '4:35:',
        ]);
        refused([
            '1:005',
            '0:100',
            '0:0:100',
            '1:30PM',
            'PM',
            ' pm',
            '4:35:00.',
            '4:35.5',
            '12345:00',
            '4 xm',
            '4:35 M',
        ]);
    });

    test('a date and a time', () => {
        taken([
            ['1/31/2020 6:00', 43861.25],
            ['2026-01-05 13:30', 46027.5625],
            ['2026-07-16 4:35 PM', 46219 + 995 / 1440],
            ['Jan 5, 2026 1:30 PM', 46027.5625],
            ['5-Jan-2026  13:30:00', 46027.5625],
            ['2026-01-01 24:00:00', 46024],
            ['1/5/2026 4 pm', 46027 + 16 / 24],
        ]);
        refused([
            '1/31/2020 6',
            '6:00 1/31/2020',
            '1/31/20206:00',
            '2026-01-05 13:30 x',
            '2/30/2026 6:00',
            '1/5/2026 25',
        ]);
    });
});

describe('never the host', () => {
    test('nothing JavaScript would read as a number slips through', () => {
        refused(['0b11', '0o17', '1n', '1e3n', '+', ' \n5', '5\n', '1,5e', '５', 'null', 'undefined', '[1]']);
        taken([['1/1/2026 ', 46023]]);
    });

    test('Arabic-Indic digits are digits', () => {
        taken([
            ['٣', 3],
            ['١٢٣', 123],
            ['١.٥', 1.5],
        ]);
    });
});

describe('parseDateTime', () => {
    test('a date, a time, and a date with a time', () => {
        expect(parseDateTime('2024-03-15', 2026)).toBe(45366);
        expect(parseDateTime(' 12:30 PM ', 2026)).toBe(0.5208333333333334);
        expect(parseDateTime('1/5/24 10:00', 2026)).toBe(45296 + 10 / 24);
        expect(parseDateTime('25:00', 2026)).toBe(25 / 24);
    });

    test('a plain number is neither', () => {
        for (const text of ['45000', '0.5', '1 1/2', '50%', '$5', '', ' ', 'abc']) {
            expect([text, parseDateTime(text, 2026)]).toEqual([text, undefined]);
        }
    });

    test('a date without a year is of the year given', () => {
        expect(parseDateTime('3/15', 2026)).toBe(46096);
        expect(parseDateTime('15-Mar', 2026)).toBe(46096);
        expect(parseDateTime('Mar-15', 2026)).toBe(46096);
        expect(parseDateTime('mar 15', 2026)).toBe(46096);
        expect(parseDateTime('1/2', 2026)).toBe(46024);
        expect(parseDateTime('Jan 5', 2026)).toBe(46027);
        expect(parseDateTime('2/29', 2024)).toBe(45351);
        expect(parseDateTime('3/15 12:00', 2026)).toBe(46096.5);
        expect(parseDateTime('1JANUARY', 2026)).toBe(46023);
        expect(parseDateTime('January1', 2026)).toBe(46023);
    });

    test('a day the month does not have that year is a year of two digits', () => {
        expect(parseDateTime('2/29', 2026)).toBe(47150);
        expect(parseDateTime('2/30', 2024)).toBe(10990);
        expect(parseDateTime('Feb 29', 2026)).toBe(47150);
        expect(parseDateTime('29-Feb', 2026)).toBe(undefined);
    });

    test('no text becomes a number that is none', () => {
        const nines = '9'.repeat(400);
        for (const text of [`${nines} 1/2`, `1 ${nines}/${nines}`, `${nines}/1/1`, `1/1/${nines}`]) {
            expect([text.length, parseNumber(text)]).toEqual([text.length, undefined]);
        }
    });

    test('a day the month of that year does not have is no date', () => {
        for (const text of ['15/3', '2/100', '0/5', '5-Janu', 'Mar 0', '0/29']) {
            expect([text, parseDateTime(text, 2026)]).toEqual([text, undefined]);
        }
    });

    test('without a year given, a date that says none is no date', () => {
        expect(parseDateTime('2024-03-15')).toBe(45366);
        expect(parseDateTime('1/2024')).toBe(45292);
        expect(parseDateTime('12:30')).toBe(12.5 / 24);
        for (const text of ['3/15', 'Mar 15', '15-Mar', '2/29', '2/30', '3/15 12:00']) {
            expect([text, parseDateTime(text)]).toEqual([text, undefined]);
        }
    });
});
