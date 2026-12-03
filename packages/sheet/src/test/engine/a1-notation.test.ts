import { describe, expect, test } from 'bun:test';
import { rowIndexToLabel } from '../../engine/a1-notation';

describe('engine/a1-notation — rowIndexToLabel', () => {
    test('0 → "1"', () => expect(rowIndexToLabel(0)).toBe('1'));
    test('9 → "10"', () => expect(rowIndexToLabel(9)).toBe('10'));
    test('99 → "100"', () => expect(rowIndexToLabel(99)).toBe('100'));
    test('negative → ""', () => expect(rowIndexToLabel(-1)).toBe(''));
});
