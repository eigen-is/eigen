// Split text to columns: the separator pattern built from the dialog's choices, and the pieces the selected column
// splits into, which the dialog previews and checks before it writes.

import { escapeRegExp } from 'es-toolkit';
import type { Sheet } from '../../engine/book/handle';
import type { Context } from '../context';
import { scalarText } from './cell';

export function getRegStr(selected: ReadonlySet<string>, otherValue: string) {
    const separators: string[] = [];
    if (selected.has('Tab')) separators.push('\\t');
    if (selected.has('semicolon')) separators.push(';');
    if (selected.has('comma')) separators.push(',');
    if (selected.has('space')) separators.push('\\s');
    if (selected.has('other') && otherValue !== '') separators.push(escapeRegExp(otherValue));
    const regStr = separators.join('|');
    return selected.has('splitsimple') && regStr !== '' ? `(?:${regStr})+` : regStr;
}

// The rows of pieces the dialog's preview shows, the first of a selection that can be a whole column.
const PREVIEW_ROWS = 100;

// Cuts the text a cell of `column` shows at the pattern. With no pattern each cell is one piece.
export function cellSplitter(pattern: string, sheet: Sheet, column: number): (row: number) => string[] {
    const reg = pattern === '' ? null : new RegExp(pattern, 'g');
    return (row) => {
        const text = sheet.display(row, column) || scalarText(sheet, row, column);
        return reg ? text.split(reg) : [text];
    };
}

// How many pieces the widest selected cell splits into, and the first rows of pieces, each padded to that width.
export function splitPieces(
    regStr: string,
    ctx: Pick<Context, 'book' | 'currentSheetId' | 'selections'>,
): { width: number; rows: string[][] } {
    const selection = ctx.selections?.[0];
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!selection || !sheet) return { width: 0, rows: [] };
    const [r1, r2] = selection.row;
    const c = selection.column[0];
    const split = cellSplitter(regStr, sheet, c);
    // An empty cell is one piece, so only the cells that hold a value can widen the split.
    let width = 1;
    for (const { r } of sheet.values([r1, c, r2, c])) width = Math.max(width, split(r).length);
    const rows: string[][] = [];
    for (let r = r1; r <= Math.min(r2, r1 + PREVIEW_ROWS - 1); r += 1) {
        const row = split(r);
        rows.push(Array.from({ length: width }, (_, j) => row[j] ?? ''));
    }
    return { width, rows };
}
