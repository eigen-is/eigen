import { describe, expect, test } from 'bun:test';
import { rangeToA1, rowIndexToLabel, toA1 } from '../../engine/a1-notation';

describe('engine/a1-notation — rowIndexToLabel', () => {
    test('0 → "1"', () => expect(rowIndexToLabel(0)).toBe('1'));
    test('9 → "10"', () => expect(rowIndexToLabel(9)).toBe('10'));
    test('99 → "100"', () => expect(rowIndexToLabel(99)).toBe('100'));
    test('negative → ""', () => expect(rowIndexToLabel(-1)).toBe(''));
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
