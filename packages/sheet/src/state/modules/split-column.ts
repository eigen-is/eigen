// Split text cuts each cell of a column into pieces at the separators picked in its dialog. This file builds the pattern
// of those separators, cuts a cell's text at it and says which rows a split writes. The dialog's preview and the writer
// both read them here, so what is written is what was shown.

import { escapeRegExp } from 'es-toolkit';
import type { Sheet } from '../../engine/book/handle';
import { plainNumberText } from '../../engine/format';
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

// Writes a number out in full, where its text would be in E notation.
const DIGITS = new Intl.NumberFormat('en', { useGrouping: false, maximumSignificantDigits: 21 });

// Cuts the text a cell of `column` shows at the pattern, or a General number's digits, as the grid can show those cut
// short. With no pattern each cell is one piece.
export function cellSplitter(pattern: string, sheet: Sheet, column: number): (row: number) => string[] {
    const reg = pattern === '' ? null : new RegExp(pattern, 'g');
    return (row) => {
        const value = sheet.value(row, column);
        const text =
            typeof value === 'number' && (sheet.look(row, column).fa ?? 'General') === 'General'
                ? DIGITS.format(Number(plainNumberText(value)))
                : sheet.display(row, column) || scalarText(sheet, row, column);
        return reg ? text.split(reg) : [text];
    };
}

// The rows from `first` to `last` a split writes, ascending: those whose cell of `column` holds a value and that the
// filter leaves in.
export function* splitRows(sheet: Sheet, column: number, first: number, last: number): Generator<number> {
    for (const { r } of sheet.values([first, column, last, column])) if (!sheet.row(r).filtered) yield r;
}

// How many pieces the widest cell splits into, and the first rows of pieces, each padded to that width.
export function splitPieces(
    regStr: string,
    ctx: Pick<Context, 'book' | 'currentSheetId' | 'selections'>,
): { width: number; rows: string[][] } {
    const selection = ctx.selections?.[0];
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!selection || !sheet) return { width: 0, rows: [] };
    const [top, bottom] = selection.row;
    const column = selection.column[0];
    const split = cellSplitter(regStr, sheet, column);
    let width = 1;
    const shown: string[][] = [];
    for (const row of splitRows(sheet, column, top, bottom)) {
        const pieces = split(row);
        width = Math.max(width, pieces.length);
        if (shown.length < PREVIEW_ROWS) shown.push(pieces);
    }
    return { width, rows: shown.map((pieces) => Array.from({ length: width }, (_, at) => pieces[at] ?? '')) };
}
