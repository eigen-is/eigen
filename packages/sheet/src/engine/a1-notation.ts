// A1 text as the editor's older code and the API's xlsx code write and read it: a cell or a rectangle as A1, and a
// sheet name quoted or bare before its `!`. How two sheet names compare and which sheet a name reads belong to the
// formula grammar (`findSheetByName`), and so does a range (`parseA1Range`). It stays free of React and the sheet's
// state.

import { columnIndexToLabel } from '@workspace/lib/sheets';

export { findSheetByName } from '@workspace/formula/text';

export function rowIndexToLabel(row: number): string {
    return row >= 0 ? `${row + 1}` : '';
}

const SIMPLE_SHEET_NAME = '[A-Za-z0-9_\\u00C0-\\u02AF]+';
export const SHEET_NAME_PREFIX = `(${SIMPLE_SHEET_NAME}|'(?:(?!').|'')*')!`;

export function unquoteSheetName(raw: string): string {
    return raw.replace(/^'|'$/g, '').replace(/''/g, "'");
}

// Inverse of unquoteSheetName: single-quote wrap with embedded quotes doubled.
export function quoteSheetName(name: string): string {
    return `'${name.replace(/'/g, "''")}'`;
}

const SIMPLE_NAME = new RegExp(`^${SIMPLE_SHEET_NAME}$`);
// A name Excel would read as something else when bare: a number, an A1 or R1C1 cell, a boolean.
const MISREAD_BARE = /^\d|^[A-Z]{1,3}\d+$|^R\d|^R?C\d|^(?:R|C|RC|TRUE|FALSE)$/i;

// The name as a ref's sheet prefix spells it: bare when Excel reads it as one, quoted otherwise, which is always legal.
export function sheetRefName(name: string): string {
    return SIMPLE_NAME.test(name) && !MISREAD_BARE.test(name) ? name : quoteSheetName(name);
}

export function toA1(row: number, col: number): string {
    return columnIndexToLabel(col) + rowIndexToLabel(row);
}

// A cell or a rectangle as A1 text, one cell without the colon; `absolute` is Excel's $A$1 form.
export function rangeToA1(
    { row, column }: { row: readonly number[]; column: readonly number[] },
    absolute = false,
): string {
    const cell = (r: number, c: number) => (absolute ? `$${columnIndexToLabel(c)}$${rowIndexToLabel(r)}` : toA1(r, c));
    const start = cell(row[0], column[0]);
    return row[0] === row[1] && column[0] === column[1] ? start : `${start}:${cell(row[1], column[1])}`;
}
