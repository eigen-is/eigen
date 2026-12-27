import { describe, expect, test } from 'bun:test';
import { FUNCTIONS } from '@workspace/formula';
import { parseXlsx, printA1 } from '@workspace/formula/text';
import { isSheetName, SHEET_DEFAULT_DIGIT_WIDTH } from '@workspace/lib/sheets';
import { openZip } from '../../lib/core/zip';
import { columnWidthToPx, legalSheetNames, maxDigitWidth, pxToColumnWidth } from '../../lib/ooxml/spreadsheetml';
import type { SheetSpec } from '../fixtures/sheets-book';
import { bookOf } from '../fixtures/sheets-book';
import { exportXlsx } from '../fixtures/xlsx';

// Each formula typed into a cell of its own in column Z of the first sheet, read back as the file stores it.
function formulasOut(formulas: string[], others: SheetSpec[] = []): string[] {
    const cells = Object.fromEntries(formulas.map((formula, row) => [`Z${row + 1}`, `=${formula}`]));
    const bytes = exportXlsx(bookOf({ cells }, ...others));
    const xml = new TextDecoder().decode(openZip(bytes).read('xl/worksheets/sheet1.xml'));
    return [...xml.matchAll(/<f(?: [^>]*)?>([^<]*)<\/f>/g)].map(([, text]) =>
        text
            .replaceAll('&quot;', '"')
            .replaceAll('&apos;', "'")
            .replaceAll('&lt;', '<')
            .replaceAll('&gt;', '>')
            .replaceAll('&amp;', '&'),
    );
}

// A file's formula as the formula bar shows it at A1.
function typedIn(written: string): string {
    const tree = parseXlsx(`=${written}`, 0, 0, () => undefined);
    return 'reason' in tree ? tree.reason : printA1(tree, 0, 0, () => undefined);
}

describe("Excel's future functions", () => {
    test('lose their prefixes on the way in, a worksheet function both, in any case', () => {
        expect(typedIn('_xlfn.IFNA(A1,0)+_xlfn._xlws.FILTER(A:A,B:B)+_XLFN.concat(1,2)')).toBe(
            '=IFNA(A1,0)+FILTER(A:A,B:B)+CONCAT(1,2)',
        );
    });

    test('gain them on the way out, and only functions Excel added after 2007', () => {
        expect(
            formulasOut([
                'IFNA(SUM(A1:A2),XLOOKUP(1,B:B,C:C))+SORT(D1:D3)+STDEV.S(A1:A2)',
                'XMATCH(1,B:B)',
                'REGEXTEST(A1,"x")+ENCODEURL(B1)',
            ]),
        ).toEqual([
            '_xlfn.IFNA(SUM(A1:A2),_xlfn.XLOOKUP(1,B:B,C:C))+_xlfn._xlws.SORT(D1:D3)+_xlfn.STDEV.S(A1:A2)',
            '_xlfn.XMATCH(1,B:B)',
            '_xlfn.REGEXTEST(A1,"x")+_xlfn.ENCODEURL(B1)',
        ]);
    });

    // The engine reads every name upper case; Excel stores an add-in's and a user function's marks lower case.
    test("an add-in's or a user function's marks go lower case, the name after them as it is", () => {
        expect(formulasOut(['_XLL.ADDIN(A1)+__XLUDF.DUMMYFUNCTION("x")+_XLUDF.FOO(1)', '_xll.ADDIN(A1)'])).toEqual([
            '_xll.ADDIN(A1)+__xludf.DUMMYFUNCTION("x")+_xludf.FOO(1)',
            '_xll.ADDIN(A1)',
        ]);
    });

    test("the engine's dotted functions are Excel's, each but four written with the prefix", () => {
        // ERROR.TYPE predates 2007, ISO.CEILING is in ECMA-376 itself, and Excel stores the last two bare.
        const unprefixed = new Set(['ERROR.TYPE', 'ISO.CEILING', 'NETWORKDAYS.INTL', 'WORKDAY.INTL']);
        const names = [...FUNCTIONS.keys()].filter((name) => name.includes('.'));
        expect(formulasOut(names.map((name) => `${name}(1)`))).toEqual(
            names.map((name) => (unprefixed.has(name) ? `${name}(1)` : `_xlfn.${name}(1)`)),
        );
    });

    test('a string or a quoted sheet name is no call', () => {
        const formula = `"IFNA(1)"&'IFNA(1)'!A1&IFNA(1,2)`;
        expect(typedIn(`"_xlfn.IFNA(""x"")"&IFNA`)).toBe(`="_xlfn.IFNA(""x"")"&IFNA`);
        expect(formulasOut([formula], [{ name: 'IFNA(1)' }])).toEqual([`"IFNA(1)"&'IFNA(1)'!A1&_xlfn.IFNA(1,2)`]);
    });

    test('round trip', () => {
        const formula = 'IFS(Y1>1,CONCAT("a","b"),TRUE,1)';
        const [written] = formulasOut([formula]);
        expect(written).toBe('_xlfn.IFS(Y1>1,_xlfn.CONCAT("a","b"),TRUE,1)');
        expect(typedIn(written)).toBe(`=${formula}`);
    });
});

describe('column widths', () => {
    test("Excel's digit for the Office defaults, at their size, and 7 px for a font it doesn't list", () => {
        expect(maxDigitWidth('Calibri', 11)).toBe(7);
        expect(maxDigitWidth('Calibri', 12)).toBe(8);
        expect(maxDigitWidth('Aptos Narrow', 11)).toBe(7);
        expect(maxDigitWidth('Arial', 10)).toBe(7);
        expect(maxDigitWidth('arial', 11)).toBe(8);
        expect(maxDigitWidth('Arial', 12)).toBe(9);
        expect(maxDigitWidth('Cambria', 11)).toBe(8);
        expect(maxDigitWidth('Times New Roman', 11)).toBe(7);
        expect(maxDigitWidth('Times New Roman', 12)).toBe(8);
        expect(maxDigitWidth('Carlito', 11)).toBe(7);
        expect(maxDigitWidth('Liberation Sans', 11)).toBe(8);
        expect(maxDigitWidth('Liberation Serif', 12)).toBe(8);
        expect(maxDigitWidth('Caladea', 11)).toBe(8);
        expect(maxDigitWidth('Wingdings', 11)).toBe(7);
        expect(maxDigitWidth(undefined, Number.NaN)).toBe(7);
        expect(maxDigitWidth('Inter', 10)).toBe(SHEET_DEFAULT_DIGIT_WIDTH);
    });

    // ECMA-376 Part 1 § 18.3.1.13: a width counts digits plus 5 px of padding, in 1/256ths.
    test("a width reads as Excel draws it: Calibri 11's default 9.140625 at 64 px, a 20-character column at 145", () => {
        expect(columnWidthToPx(9.140625, 7)).toBe(64);
        expect(columnWidthToPx(20.7109375, 7)).toBe(145);
        // A writer that names the characters without the padding gets 5 px less, as Excel shows 8.43 as 7.71.
        expect(columnWidthToPx(8.43, 7)).toBe(59);
        expect(columnWidthToPx(20, 7)).toBe(140);
        expect(pxToColumnWidth(64, 7)).toBe(9.140625);
        expect(pxToColumnWidth(145, 7)).toBe(20.7109375);
    });

    test('every pixel width survives the round trip at any digit', () => {
        for (let digit = 5; digit <= 16; digit++)
            for (let px = 0; px <= 2000; px++) expect(columnWidthToPx(pxToColumnWidth(px, digit), digit)).toBe(px);
    });
});

describe('legalSheetNames', () => {
    test('every name it gives follows the rule, a cut through a surrogate pair too', () => {
        const emoji = String.fromCodePoint(0x1f600);
        const names = legalSheetNames([
            'a:b',
            "'x'",
            '',
            ' ',
            "''",
            'x'.repeat(40),
            `${'y'.repeat(30)}${emoji}`,
            'a[b]/c',
        ]);
        expect(names.every(isSheetName)).toBe(true);
        expect(names[2]).toBe('Sheet3');
        expect(names[3]).toBe('Sheet4');
        expect(names[6]).toBe('y'.repeat(30));
    });

    test('a reserved name is numbered, and the first holding any other keeps it', () => {
        expect(legalSheetNames(['history', 'Data', 'DATA'], ['History'])).toEqual(['history (2)', 'Data', 'DATA (2)']);
    });
});
