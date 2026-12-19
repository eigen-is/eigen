// Plain helpers for reading formula text, which the grid and the xlsx export share: the operators the formula editor's
// walker stops at, whether a text is a reference, and the cells it covers. A reference is read by the formula grammar,
// so a link, a list's source or a highlighted range reads exactly what a formula reads, and the export writes a
// validation's list source as a range only where the grid reads one. Nothing here reads a workbook.

import type { SheetFinder } from '@workspace/formula/text';
import { parseRangeText, sheetNameKey } from '@workspace/formula/text';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { FormulaDependency } from './types';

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

// The cells a reference covers, or null when it is none or names a sheet that isn't there.
export function resolveCellRange(
    findSheet: SheetFinder,
    reference: string,
    formulaSheetId: string,
): FormulaDependency | null {
    const range = parseRangeText(reference, findSheet);
    if (range === null || range.missing !== undefined) return null;
    const [top, left, bottom, right] = range.rect;
    return { row: [top, bottom], column: [left, right], sheetId: range.sheet ?? formulaSheetId };
}
