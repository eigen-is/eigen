import { describe, expect, test } from 'bun:test';
import { FUNCTION_ARITY } from '@workspace/formula/names';
import { sheetFinder, storedText } from '@workspace/formula/text';
import { buildCurrencyPattern } from '../../components/FormatDialogs/format-pattern';
import { sheetNames } from '../../engine/book/handle';
import { formulaFormat } from '../../engine/formula-format';
import type { SheetSpec } from '../book';
import { reader, workbookOf } from '../book';

const DAY = 'yyyy-MM-dd';
const DAY_TIME = 'yyyy-MM-dd h:mm';
const DATE = 'dd/MM/yyyy';
const DATE_TIME = 'dd/MM/yyyy HH:mm:ss';
const EURO = '€#,##0.00';
const DOLLAR = '[$$-409]#,##0.00';

// A1:A2 are days, A3 a day with a time, A4 a time and A5 one with seconds; B1 euros, B2 dollars, B3 a percent, B4 a
// grouped number and B5 a day in another format; C1 is plain, C2:C4 wear a format that says nothing. D is a header
// over euros, F:H a table with days in G and euros in H. J is a day over plain numbers, K one over euros.
const SHEET: SheetSpec = {
    looks: [
        ['A1:A2', { fa: DAY }],
        ['A3', { fa: DAY_TIME }],
        ['A4', { fa: 'h:mm' }],
        ['A5', { fa: 'h:mm:ss' }],
        ['B1', { fa: EURO }],
        ['B2', { fa: DOLLAR }],
        ['B3', { fa: '0%' }],
        ['B4', { fa: '#,##0' }],
        ['B5', { fa: 'd MMM yyyy' }],
        ['C2', { fa: '@' }],
        ['C3', { fa: ';;;' }],
        ['C4', { bl: 1 }],
        ['D2:D9', { fa: EURO }],
        ['G2:G9', { fa: DAY }],
        ['H2:H9', { fa: EURO }],
        ['J1:K1', { fa: DAY }],
        ['K2:K9', { fa: EURO }],
        ['L1:L9', { fa: '0' }],
    ],
};
const OTHER: SheetSpec = { name: 'Data', looks: [['A1', { fa: 'd MMM yyyy' }]] };

// The format of a formula typed in J10.
function formatOf(typed: string, ...specs: SheetSpec[]): string {
    const book = reader(workbookOf(...(specs.length > 0 ? specs : [SHEET, OTHER])));
    const stored = storedText(typed, 9, 9, sheetFinder(sheetNames(book)));
    if (typeof stored !== 'string') throw new Error(`${typed} is ${stored.reason}`);
    const [sheet] = book.sheets();
    return formulaFormat({ book, sheet, row: 9, column: 9 }, stored);
}

describe('formulaFormat', () => {
    test.each(['zł', 'kr', 'CHF', '₽'])(
        'a currency in %s from the Custom currencies dialog lives through a formula',
        (symbol) => {
            const fa = buildCurrencyPattern(symbol, 'symbolLast');
            const amounts: SheetSpec = { looks: [['A1:A2', { fa }]] };
            expect(['=A1*2', '=A1+1', '=SUM(A1:A2)'].map((typed) => formatOf(typed, amounts))).toEqual([fa, fa, fa]);
        },
    );

    test.each([
        // A reference, and a range by its first cell with a format.
        ['=A1', DAY],
        ['=$B$1', EURO],
        ['=C1', 'General'],
        ['=C2', 'General'],
        ['=C3', 'General'],
        ['=C2:C5', 'General'],
        ['=Data!A1', 'd MMM yyyy'],
        ['=Gone!A1', 'General'],
        ['=SUM(D1:D9)', EURO],
        ['=SUM(B3:B1)', EURO],
        ['=SUM(B1:A1)', DAY],
        ['=SUM(D:D)', EURO],
        ['=SUM(2:2)', DAY],
        ['=SUM(C:D)', EURO],
        // A day in the first row alone of a taller range is a header, and any other format there counts.
        ['=MAX(J:J)', 'General'],
        ['=SUMIF(A:A,"Rent",J:J)', 'General'],
        ['=SUMIF(A:A,"Rent",K1:K9)', EURO],
        ['=VLOOKUP("Rent",I:K,2,FALSE)', 'General'],
        ['=VLOOKUP("Rent",I:K,3,FALSE)', EURO],
        ['=MAX(A2:A3)', DAY_TIME],
        ['=MAX(J1)', DAY],
        ['=MAX(J1:K1)', DAY],
        ['=MAX(B1:B9)', EURO],
        ['=MAX(B3:B9)', '0%'],
        // Sums and differences.
        ['=A1+30', DAY],
        ['=30+A1', DAY],
        ['=C1+A1', DAY],
        ['=A1+A2', DAY],
        ['=A1-A2', 'General'],
        ['=A3-A1', 'General'],
        ['=A1-A2+A1', DAY],
        ['=A1+A4', DATE_TIME],
        ['=A4+A1', DATE_TIME],
        ['=A1-A4', DATE_TIME],
        ['=A4-A4', '[h]:mm'],
        ['=A4+A4+A4', '[h]:mm'],
        ['=A4-A5', '[h]:mm:ss'],
        ['=A4+0.5', 'h:mm'],
        ['=A4-8/24', '[h]:mm'],
        ['=A5-C1', '[h]:mm:ss'],
        ['=A4-A1', 'General'],
        ['=C2-A1', 'General'],
        ['=C1-TODAY()', 'General'],
        ['=46000-A1', 'General'],
        ['=B1-A1', 'General'],
        ['=1-A4', 'h:mm'],
        ['=B1+B2', EURO],
        ['=B2+B1', DOLLAR],
        ['=B4+1', '#,##0'],
        ['=1-B3', '0%'],
        // Products and quotients.
        ['=B1*2', EURO],
        ['=2*B1', EURO],
        ['=B1*B3', EURO],
        ['=B1*(1+B3)', EURO],
        ['=B1*B2', 'General'],
        ['=B1/2', EURO],
        ['=2/B1', 'General'],
        ['=B1/B2', 'General'],
        ['=B3*2', 'General'],
        ['=B4*2', 'General'],
        ['=(A4-A5)*24', 'General'],
        ['=A1*2', 'General'],
        // The other operators, literals and what has no format.
        ['=-B1', EURO],
        ['=+B1', EURO],
        ['=((B1))', EURO],
        ['=B1%', 'General'],
        ['=B1^2', 'General'],
        ['=A1&""', 'General'],
        ['=A1>A2', 'General'],
        ['=1+1', 'General'],
        ['="x"', 'General'],
        ['={1,2}', 'General'],
        ['=Rate', 'General'],
        ['=A1+', 'General'],
        // Dates and times the function itself makes.
        ['=TODAY()', DATE],
        ['=today()+1', DATE],
        ['=TODAY()-A1', 'General'],
        ['=NOW()', DATE_TIME],
        ['=NOW()-TODAY()', 'General'],
        ['=DATE(2026,1,5)', DATE],
        ['=TIME(1,30,0)', 'HH:mm:ss'],
        ['=TODAY()+TIME(1,30,0)', DATE_TIME],
        ['=EDATE(A1,1)', DAY],
        ['=EDATE("2026-01-05",1)', DATE],
        ['=EOMONTH(C1,0)', DATE],
        ['=WORKDAY(B1,5)', DATE],
        ['=WORKDAY.INTL(B5,5)', 'd MMM yyyy'],
        ['=EDATE()', DATE],
        // Totals and roundings.
        ['=SUM(1,C1,B1,A1)', EURO],
        ['=SUM(A1:A2)', DAY],
        ['=SUM(A4:A5)', '[h]:mm'],
        ['=SUM(A5,A4)', '[h]:mm:ss'],
        ['=AVERAGE(A4:A5)', 'h:mm'],
        ['=MAX(0,A4-A4)', '[h]:mm'],
        ['=MIN(A1,TODAY())', DAY],
        ['=MEDIAN(B1,B2)', EURO],
        ['=ROUND(B1/3,2)', EURO],
        ['=ROUND()', 'General'],
        ['=ABS(-B1)', EURO],
        ['=LARGE(B1:B2,1)', EURO],
        ['=SMALL(A4:A5,1)', 'h:mm'],
        ['=MAXIFS(A4:A5,B4:B5,">0")', 'h:mm'],
        ['=MINIFS(D1:D9,A1:A9,">0")', EURO],
        ['=COUNT(A1:A2)', 'General'],
        ['=YEAR(A1)', 'General'],
        ['=SUMIF(A1:A2,">0",B1:B2)', EURO],
        ['=SUMIF(A1:A2,">0",C1)', 'General'],
        ['=SUMIF(B1:B2,">0")', EURO],
        ['=SUMIF(A4:A5,">0")', '[h]:mm'],
        ['=SUMIFS(D1:D9,A1:A9,">0")', EURO],
        // Branches agree, a plain cell has a say and a literal has none.
        ['=IF(C1,A1,A2)', DAY],
        ['=IF(C1,A1,B5)', DAY],
        ['=IF(C1,A1,B1)', 'General'],
        ['=IF(C1,B1,B2)', 'General'],
        ['=IF(C1,A1,C1)', 'General'],
        ['=IF(C1,C1,A1)', 'General'],
        ['=IF(C1,L1,C1)', 'General'],
        ['=IF(C1,C1,L1)', 'General'],
        ['=IF(C1,A1,NA())', DAY],
        ['=NA()', 'General'],
        ['=IF(C1,A1,"")', DAY],
        ['=IF(C1,-1,A1)', DAY],
        ['=IF(C1,,A1)', DAY],
        ['=IF(C1,A1)', DAY],
        ['=IF(A1,1,2)', 'General'],
        ['=IFERROR(B1/C1,0)', EURO],
        ['=IFNA(VLOOKUP(C1,F1:H9,2,FALSE),"")', DAY],
        // Lookups, by the column a number names.
        ['=INDEX(D1:D9,3)', EURO],
        ['=INDEX(D1:D9,3,C1)', EURO],
        ['=INDEX(F1:H9,3,3)', EURO],
        ['=INDEX(F1:H9,3)', 'General'],
        ['=INDEX(F1:H9,3,0)', 'General'],
        ['=INDEX(F1:F9,3,2)', 'General'],
        ['=INDEX(H1:I9,3,0)', 'General'],
        ['=INDEX(A1:C9,3,0)', 'General'],
        ['=INDEX(F1:H9,3,2.5)', DAY],
        ['=VLOOKUP(C1,F1:H9,2,FALSE)', DAY],
        ['=VLOOKUP(C1,H9:F1,3,FALSE)', EURO],
        ['=VLOOKUP(C1,F:H,3,FALSE)', EURO],
        ['=VLOOKUP(C1,F1:G9,3,FALSE)', 'General'],
        ['=VLOOKUP(C1,F1:H9,C1,FALSE)', 'General'],
        ['=VLOOKUP(C1)', 'General'],
        ['=XLOOKUP(C1,F1:F9,G1:G9)', DAY],
        ['=XLOOKUP(C1,F1:F9,F1:F9,A1)', 'General'],
    ])('%s gives %s', (typed, format) => {
        expect(formatOf(typed)).toBe(format);
    });

    test('the functions the engine computes that give a format are these', () => {
        const names = [...FUNCTION_ARITY.keys()].filter((name) => formatOf(`=${name}(A1,A1,A1)`) !== 'General');
        expect(names.join(' ')).toBe(
            'ABS AVERAGE DATE EDATE EOMONTH IF IFERROR IFNA INDEX LARGE MAX MAXIFS MEDIAN MIN MINIFS NOW ROUND ' +
                'ROUNDDOWN ROUNDUP SMALL SUM SUMIF SUMIFS TIME TODAY VLOOKUP WORKDAY WORKDAY.INTL XLOOKUP',
        );
    });

    test('a reference that points off the grid, or to a sheet that is gone, gives none', () => {
        const book = reader(workbookOf(SHEET));
        const [sheet] = book.sheets();
        const stored = ['=R[-10]C', '=SUM(RC[-10]:RC)', '=[s9]!R1C1', '=R1C1'];
        expect(stored.map((text) => formulaFormat({ book, sheet, row: 9, column: 9 }, text))).toEqual([
            'General',
            'General',
            'General',
            DAY,
        ]);
    });

    test('a range is read for its first 100 runs of one look', () => {
        const striped = (runs: number): SheetSpec => ({
            looks: [
                ...Array.from({ length: runs }, (_, row) => [`A${row + 1}`, { fs: 11 + (row % 2) }] as const),
                [`A${runs + 1}`, { fa: EURO }],
            ],
        });
        expect(formatOf('=SUM(A:A)', striped(99))).toBe(EURO);
        expect(formatOf('=SUM(A:A)', striped(100))).toBe('General');
    });

    test('a chain of thousands of operands is read', () => {
        expect(formatOf(`=B1${'+1'.repeat(3000)}`)).toBe(EURO);
    });
});
