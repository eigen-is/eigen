// Split text to columns: the separator pattern built from the dialog's choices, and the preview of the split selected
// column.

import { escapeRegExp } from 'es-toolkit';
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

// One row of pieces per selected cell, the short rows padded to the widest. With no pattern, each cell is one piece.
export function getDataArr(regStr: string, ctx: Context) {
    const selection = ctx.selections?.[0];
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!selection || !sheet) return [];
    const [r1, r2] = selection.row;
    const c = selection.column[0];
    const reg = regStr === '' ? null : new RegExp(regStr, 'g');
    const rows: string[][] = [];
    for (let r = r1; r <= r2; r += 1) {
        const text = sheet.display(r, c) || scalarText(sheet, r, c);
        rows.push(reg ? text.split(reg) : [text]);
    }
    const width = Math.max(...rows.map((row) => row.length));
    return rows.map((row) => Array.from({ length: width }, (_, j) => row[j] ?? ''));
}
