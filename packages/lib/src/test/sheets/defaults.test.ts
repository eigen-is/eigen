import { describe, expect, test } from 'bun:test';
import { SHEET_DEFAULT_COL_WIDTH, sheetColumnsWidth, sheetRowsHeight } from '../../sheets/defaults';
import type { Sheet } from '../../sheets/types';

const sheet: Sheet = {
    id: 'fixture-2',
    name: 'Sheet1',
    defaultRowHeight: 25,
    config: { columnlen: { 0: 50, 2: 80 }, colhidden: { 1: 0 }, rowlen: { 1: 40 }, rowhidden: { 0: 0, 3: 0 } },
};

describe('sheetColumnsWidth and sheetRowsHeight', () => {
    test('add the lengths of the shown lines, a hidden one none', () => {
        expect(sheetColumnsWidth(sheet, 0, 3)).toBe(130 + SHEET_DEFAULT_COL_WIDTH);
        expect(sheetColumnsWidth(sheet, 1, 1)).toBe(0);
        expect(sheetRowsHeight(sheet, 0, 4)).toBe(40 + 25 + 25);
    });
});
