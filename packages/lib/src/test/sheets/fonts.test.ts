import { describe, expect, test } from 'bun:test';
import { cellFontName, cellFontSize, fittedRowHeight, SHEET_DEFAULT_DIGIT_WIDTH } from '../../sheets/fonts';

describe('cellFontName', () => {
    test('an index names the bundled font at it', () => {
        expect(cellFontName(0)).toBe('Inter');
        expect(cellFontName(2)).toBe('JetBrains Mono');
        expect(cellFontName(9)).toBeUndefined();
    });

    test('a name is itself, a stored stack its first family in the bundled spelling', () => {
        expect(cellFontName('Georgia')).toBe('Georgia');
        expect(cellFontName("'jetbrains mono', sans-serif")).toBe('JetBrains Mono');
        expect(cellFontName('"Source Serif 4", serif')).toBe('Source Serif 4');
    });

    test('a numeric string is a name, not an index', () => {
        expect(cellFontName('2')).toBe('2');
    });

    // A peer writes `ff`, and the name ends up in a CSS declaration and in ctx.font.
    test.each([
        ['Inter;position:fixed'],
        ['Inter\nposition:fixed'],
        ['Inter\r'],
        ['url(x)'],
        ['Bell "MT"'],
        ["O'Neill"],
        ['Foo\\'],
        ['Inter\u0000'],
    ])('a name that could leave its CSS string, %p, is none', (ff) => {
        expect(cellFontName(ff)).toBeUndefined();
    });

    test('a name with other punctuation is itself', () => {
        expect(cellFontName('Bell MT & Co')).toBe('Bell MT & Co');
    });

    test('no font is none', () => {
        expect(cellFontName(undefined)).toBeUndefined();
        expect(cellFontName('')).toBeUndefined();
    });
});

describe('cellFontSize', () => {
    test("a size is kept whole in Excel's 1 to 409 points, past them the nearest end", () => {
        expect(cellFontSize(409)).toBe(409);
        expect(cellFontSize(10.25)).toBe(10.25);
        expect(cellFontSize(1e308)).toBe(409);
        expect(cellFontSize(0.5)).toBe(1);
    });

    test('a string size is its number, and one that is no size the sheet default', () => {
        expect(cellFontSize('14')).toBe(14);
        expect(cellFontSize(Number.NaN)).toBe(10);
        expect(cellFontSize(Number.POSITIVE_INFINITY)).toBe(10);
        expect(cellFontSize(undefined)).toBe(10);
    });
});

test("the column unit is Inter's widest digit at 10pt, in whole pixels", () => {
    expect(SHEET_DEFAULT_DIGIT_WIDTH).toBe(9);
});

// Google Sheets' rows for an xlsx with no heights, read off its canvas (1 and 2 Dec 2026).
test('a fitted row is as tall as Google Sheets draws 1, 2, 3 and 5 lines of 10 and 14 pt and a line of 25, and never past 409 pt', () => {
    expect([1, 2, 3, 5].map((lines) => fittedRowHeight(lines, 10))).toEqual([17, 33, 49, 81]);
    expect([1, 2, 3, 5].map((lines) => fittedRowHeight(lines, 14))).toEqual([23, 45, 67, 111]);
    // 25 pt is 33 whole px, so its line is 38: 1.13 times its unrounded 33.3 px would be 39.
    expect(fittedRowHeight(1, 25)).toBe(39);
    expect(fittedRowHeight(100, 20)).toBe(545);
});
