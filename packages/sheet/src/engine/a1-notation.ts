// A1 text the formula grammar leaves out: a row's label, as a chart's range picker shows it, and a quoted sheet name
// read back as the name, as the API's xlsx code reads an address. A cell's and a rectangle's text, how a name is
// spelled before its `!`, how two names compare and which sheet a name reads belong to the formula grammar
// (`toA1`, `quoteSheetName`, `findSheetByName`). It stays free of React and the sheet's state.

export { rangeToA1, toA1 } from '@workspace/formula/text';

export function rowIndexToLabel(row: number): string {
    return row >= 0 ? `${row + 1}` : '';
}

// A quoted sheet name as the name itself; a bare one is already that.
export function unquoteSheetName(raw: string): string {
    return raw.replace(/^'|'$/g, '').replace(/''/g, "'");
}
