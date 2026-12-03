// Plain helpers for reading formula text, which the grid and the xlsx export share: the operators the formula editor's
// walker stops at, whether a text is a reference, and the cells it covers. A reference is read by the formula grammar,
// so a link, a list's source or a highlighted range reads exactly what a formula reads, and the export writes a
// validation's list source as a range only where the grid reads one. Nothing here reads a workbook.

import type { FormulaNode, SheetFinder } from '@workspace/formula/text';
import { NodeKind, parseA1, RefKind, SheetKind, sheetNameKey } from '@workspace/formula/text';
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
    return referenceIn(text, (name) => ({ id: sheetNameKey(name) })) !== null;
}

// The cells a reference covers, or null when it is none or names a sheet that isn't there. A whole column or row
// spans every row or column, and a reversed range (B3:A1) reads as its sorted twin.
export function resolveCellRange(
    findSheet: SheetFinder,
    reference: string,
    formulaSheetId: string,
): FormulaDependency | null {
    const node = referenceIn(reference, findSheet);
    if (node === null) return null;
    const { op, row, column } = node;
    const cell = op === RefKind.Cell;
    return {
        row: op === RefKind.Columns ? [0, LAST_ROW] : sorted(row, cell ? row : node.row2),
        column: op === RefKind.Rows ? [0, LAST_COLUMN] : sorted(column, cell ? column : node.column2),
        sheetId: node.sheetKind === SheetKind.Id ? node.sheet : formulaSheetId,
    };
}

// The reference that is the whole text on one of the finder's sheets, or none, a 3-D or another workbook's included.
// The parser would also take a formula's = and the whitespace around it, which a reference has none of.
function referenceIn(text: string, findSheet: SheetFinder): FormulaNode | null {
    if (text.startsWith('=') || text.trim() !== text) return null;
    const node = parseA1(text, 0, 0, findSheet);
    if ('reason' in node || node.kind !== NodeKind.Ref) return null;
    return node.sheetKind === SheetKind.Host || node.sheetKind === SheetKind.Id ? node : null;
}

function sorted(a: number, b: number): [number, number] {
    return a > b ? [b, a] : [a, b];
}
