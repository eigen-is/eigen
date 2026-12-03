// A1 text as the editor's older code and the API's xlsx code write it: a cell or a rectangle as A1, and a quoted
// sheet name read back as the name. How a name is spelled before its `!`, how two names compare and which sheet a
// name reads belong to the formula grammar (`quoteSheetName`, `findSheetByName`), and so does a range
// (`parseA1Range`). It stays free of React and the sheet's state.

import { columnIndexToLabel } from '@workspace/lib/sheets';

export function rowIndexToLabel(row: number): string {
    return row >= 0 ? `${row + 1}` : '';
}

// A quoted sheet name as the name itself; a bare one is already that.
export function unquoteSheetName(raw: string): string {
    return raw.replace(/^'|'$/g, '').replace(/''/g, "'");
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
