// The package's text entry: what a host needs to read, print and rewrite formula text without an engine, such as
// parseStored, printA1 and transformLines, with the grid's labels and the limits of a stored text. The sheet package
// and the API's importers and exporters import it. It holds no code of its own.

export { offGrid } from './edit/leaves';
export type { Edit, Span } from './edit/map';
export { editOf, firstPushed, GONE, keptFrom, keptSpans, mapIndex, mapSpan, spanEnd } from './edit/map';
export type { Move } from './edit/move';
export { transformMove } from './edit/move';
export { bindSheet } from './edit/sheets';
export type { LineEdit, SheetEdit } from './edit/transform';
export { hostClasses, sheetEdit, transformLines } from './edit/transform';
export { columnIndex, columnLabel, GRID_COLUMNS, GRID_ROWS, isLine, rangeToA1, toA1 } from './text/a1';
export { ERROR_LITERALS, Token } from './text/lexer';
export {
    MAX_ARGUMENTS,
    MAX_NESTING,
    MAX_STORED_LENGTH,
    parseA1,
    parseA1Range,
    parseStored,
} from './text/parser';
export { printA1, printStored, printXlsx, storedKey } from './text/printer';
export { referencesOf } from './text/shapes';
export { findSheetByName, quoteSheetName, sheetFinder, sheetNameKey } from './text/sheet-name';
export type { Table, TableFinder } from './text/tables';
export { resolveTables } from './text/tables';
export { tokens } from './text/tokens';
export type { FormulaNode } from './text/tree';
export { NodeKind, RefFlag, RefKind, SheetKind } from './text/tree';
export { storedText, typedText } from './text/typed';
export { foreignAsFiled, intersect, parseXlsx } from './text/xlsx';
export { LAST_SERIAL } from './values/dates';
