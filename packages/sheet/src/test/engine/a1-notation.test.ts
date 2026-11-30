import { describe, expect, test } from 'bun:test';
import { parseOffGridRange, rangeToA1, rowIndexToLabel, sheetRefName, toA1 } from '../../engine/a1-notation';

// Excel's own files quote every sheet named like a cell or starting with a digit: 93 and 961 refs in the xlsx corpus,
// none bare. The R1C1 forms and the booleans follow the same reading, and quotes are always legal.
describe('engine/a1-notation — sheetRefName', () => {
    test.each([
        'Q1',
        'q1',
        'AB12',
        'XFD1048576',
        'R1C1',
        'r1c1',
        'RC',
        'R',
        'C',
        'R2',
        'C3',
        'R2D2',
        'RC1',
        '2024',
        '1a',
    ])('%s reads as something else, so it is quoted', (name) => expect(sheetRefName(name)).toBe(`'${name}'`));
    test.each(['TRUE', 'false'])('%s reads as a boolean, so it is quoted', (name) => {
        expect(sheetRefName(name)).toBe(`'${name}'`);
    });
    test.each(['Sheet1', 'Data', 'Q1_2024', 'Übersicht', 'Rates', 'Costs', 'TRUE1X', '_1'])('%s stays bare', (name) => {
        expect(sheetRefName(name)).toBe(name);
    });
    test('a name with a space or a quote is quoted, its quotes doubled', () => {
        expect(sheetRefName('My Sheet')).toBe("'My Sheet'");
        expect(sheetRefName("It's")).toBe("'It''s'");
    });
});

describe('engine/a1-notation — rowIndexToLabel', () => {
    test('0 → "1"', () => expect(rowIndexToLabel(0)).toBe('1'));
    test('9 → "10"', () => expect(rowIndexToLabel(9)).toBe('10'));
    test('99 → "100"', () => expect(rowIndexToLabel(99)).toBe('100'));
    test('negative → ""', () => expect(rowIndexToLabel(-1)).toBe(''));
});

// The xlsx rules import cuts a range that reaches past the grid to it, so a corner past the grid is read here.
describe('engine/a1-notation — parseOffGridRange', () => {
    test.each([
        ['A1:B3', { start: { col: 0, row: 0 }, end: { col: 1, row: 2 } }],
        ['C5', { start: { col: 2, row: 4 }, end: { col: 2, row: 4 } }],
        ["'My Sheet'!$A$1:B2", { start: { col: 0, row: 0 }, end: { col: 1, row: 1 } }],
        ['C5:A2', { start: { col: 2, row: 4 }, end: { col: 0, row: 1 } }],
        ['B2:A99999999', { start: { col: 1, row: 1 }, end: { col: 0, row: 99999998 } }],
        ['XFE1', { start: { col: 16384, row: 0 }, end: { col: 16384, row: 0 } }],
    ])('%s', (text, expected) => expect(parseOffGridRange(text)).toEqual(expected));

    test.each(['notarange', '', 'A:A', 'A0', 'A1:'])('%p is no range', (text) =>
        expect(parseOffGridRange(text)).toBeNull(),
    );
});

describe('engine/a1-notation — toA1', () => {
    test('(0, 0) → A1', () => expect(toA1(0, 0)).toBe('A1'));
    test('(9, 26) → AA10', () => expect(toA1(9, 26)).toBe('AA10'));
    test('(2, 1) → B3', () => expect(toA1(2, 1)).toBe('B3'));
    test('(0, 25) → Z1', () => expect(toA1(0, 25)).toBe('Z1'));
});

describe('engine/a1-notation — rangeToA1', () => {
    test('a cell is its own ref, a rectangle its corners', () => {
        expect(rangeToA1({ row: [1, 1], column: [2, 2] })).toBe('C2');
        expect(rangeToA1({ row: [0, 9], column: [0, 27] })).toBe('A1:AB10');
    });
    test("absolute is Excel's $A$1 form", () => {
        expect(rangeToA1({ row: [1, 1], column: [2, 2] }, true)).toBe('$C$2');
        expect(rangeToA1({ row: [0, 1048575], column: [1, 1] }, true)).toBe('$B$1:$B$1048576');
    });
});
