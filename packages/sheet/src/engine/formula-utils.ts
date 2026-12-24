// Plain helpers for reading formula text in the editor: the operators the formula editor's walker stops at, where a
// whole column or row ends, and whether a text is a reference. A reference is read by the formula grammar, so the
// editor colors exactly what a formula reads as one. Nothing here reads a workbook.

import { parseRangeText, sheetNameKey } from '@workspace/formula/text';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';

// Where a whole column or row ends: Excel's last row and column, whatever a sheet holds today, so growing a grid moves
// no reference. A reader of cells stops at its sheet's own end.
export const LAST_ROW = REFERENCE_ROW_COUNT - 1;
export const LAST_COLUMN = REFERENCE_COLUMN_COUNT - 1;

// The operators a formula's text walkers stop at. A two-character one is matched before its first character.
export const formulaOperators: ReadonlySet<string> = new Set([
    '<>',
    '<=',
    '>=',
    '=',
    '+',
    '-',
    '>',
    '<',
    '/',
    '*',
    '%',
    '&',
    '^',
]);

// True for a cell (A1, $A$1), a range (A1:B3) and a whole column or row (A:C, 1:2), on the formula's sheet or on
// another (Sheet1!A1), whether or not that sheet is there.
export function iscelldata(text: string): boolean {
    // Any name is a sheet here, keyed so that a range's two corners compare as one sheet, as Data!A1:data!B2 does.
    return parseRangeText(text, (name) => ({ id: sheetNameKey(name) })) !== null;
}
