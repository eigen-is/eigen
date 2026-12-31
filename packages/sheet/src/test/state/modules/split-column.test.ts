// Split text to columns: the separator pattern the dialog's choices build, and the pieces it previews and writes.

import { describe, expect, test } from 'bun:test';
import { GRID_ROWS } from '@workspace/formula/text';
import { getRegStr, splitPieces } from '../../../state/modules/split-column';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

const splits = (selected: string[], other: string, text: string) =>
    text.split(new RegExp(getRegStr(new Set(selected), other), 'g'));

describe('getRegStr', () => {
    test('an Other separator is the literal text typed, so a regex character neither throws nor means anything', () => {
        expect(splits(['other'], '(', 'a(b')).toEqual(['a', 'b']);
        expect(splits(['other'], '.', 'a.b')).toEqual(['a', 'b']);
        expect(splits(['other', 'comma'], '+', 'a+b,c')).toEqual(['a', 'b', 'c']);
    });

    test('treating consecutive separators as one splits on the chosen separators only', () => {
        expect(splits(['comma', 'semicolon', 'splitsimple'], '', 'a,;b|c')).toEqual(['a', 'b|c']);
    });

    test('a separator word as Other stays whole when consecutive ones count as one', () => {
        expect(splits(['other', 'splitsimple'], 'ab', 'xababy b')).toEqual(['x', 'y b']);
    });

    test('nothing chosen splits nothing', () => {
        expect(getRegStr(new Set(['splitsimple']), '')).toBe('');
    });
});

describe('splitPieces', () => {
    const column = (rows: number, cells: Record<string, string>) =>
        bookContext(workbookOf({ cells }), { selections: [{ row: [0, rows - 1], column: [0, 0] }] });

    test('pads every previewed row to the widest cell of the selection', () => {
        expect(splitPieces(',', column(3, { A1: 'a,b', A2: 'c', A3: 'd,e,f' }))).toEqual({
            width: 3,
            rows: [
                ['a', 'b', ''],
                ['c', '', ''],
                ['d', 'e', 'f'],
            ],
        });
    });

    // A whole column is a million rows: the widest cell is counted over all of them, and the preview shows the first.
    test('counts the widest cell of a whole column and previews its first rows', () => {
        const pieces = splitPieces(',', column(GRID_ROWS, { A1: 'a', A900000: 'x,y,z' }));
        expect(pieces.width).toBe(3);
        expect(pieces.rows.length).toBeLessThanOrEqual(100);
        expect(pieces.rows[0]).toEqual(['a', '', '']);
    });

    test('a row the filter leaves out neither widens the split nor shows, and a blank row does not show', () => {
        const book = workbookOf({
            cells: { A1: 'a,b', A2: 'x,y,z', A4: 'c,d' },
            records: {
                filter: { f: { rect: [0, 0, 3, 0] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[1, 1]] } },
            },
        });
        const ctx = bookContext(book, { selections: [{ row: [0, 3], column: [0, 0] }] });
        expect(splitPieces(',', ctx)).toEqual({
            width: 2,
            rows: [
                ['a', 'b'],
                ['c', 'd'],
            ],
        });
    });
});
