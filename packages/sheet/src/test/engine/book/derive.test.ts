import { describe, expect, test } from 'bun:test';
import type { Rect } from '@workspace/lib/sheets/ops';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Intent } from '../../../engine/book/derive';
import { deriveOps } from '../../../engine/book/derive';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';

const sort = (rect: Rect, ascending = true, column = rect[1]): Intent => ({
    kind: 'sort',
    sheet: 's1',
    rect,
    column,
    ascending,
});

// The column's values down the rectangle once the sort's ops landed.
function sorted(spec: SheetSpec, intent: Intent): unknown[] {
    const book = workbookOf(spec);
    applyOps(book, deriveOps(reader(book), intent));
    book.engine.recalc();
    const sheet = reader(book).sheet('s1');
    const [top, , bottom] = intent.rect;
    return Array.from({ length: bottom - top + 1 }, (_, at) => sheet?.display(top + at, intent.column));
}

describe('engine/book/derive — a sort', () => {
    test('orders numbers, texts and booleans, then errors, and puts blanks last either way', () => {
        const cells = { A1: 'b', A2: 3, A3: true, A4: '=1/0', A6: 'A', A7: -1, A8: false };
        expect(sorted({ cells }, sort([0, 0, 7, 0]))).toEqual(['-1', '3', 'A', 'b', 'FALSE', 'TRUE', '#DIV/0!', '']);
        expect(sorted({ cells }, sort([0, 0, 7, 0], false))).toEqual([
            '#DIV/0!',
            'TRUE',
            'FALSE',
            'b',
            'A',
            '3',
            '-1',
            '',
        ]);
    });

    test('keeps equal keys in the order they stood, both ways, and moves the whole row by the key column', () => {
        const spec: SheetSpec = { cells: { A1: 1, B1: 'first', A2: 0, B2: 'zero', A3: 1, B3: 'second' } };
        expect(sorted(spec, sort([0, 0, 2, 1], true, 1))).toEqual(['first', 'second', 'zero']);
        expect(sorted(spec, sort([0, 0, 2, 1]))).toEqual(['0', '1', '1']);
        const book = workbookOf(spec);
        applyOps(book, deriveOps(reader(book), sort([0, 0, 2, 1], false)));
        const sheet = reader(book).sheet('s1');
        expect([0, 1, 2].map((row) => sheet?.display(row, 1))).toEqual(['first', 'second', 'zero']);
    });

    test('sorts by computed values', () => {
        expect(sorted({ cells: { A1: '=2*5', A2: '=1+1', A3: 7 } }, sort([0, 0, 2, 0]))).toEqual(['2', '7', '10']);
    });

    test('leaves every hidden row where it is, by the filter or by hand, as Excel and Google Sheets do', () => {
        const spec: SheetSpec = {
            cells: { A1: 3, A2: 9, A3: 1, A4: 5, A5: 0 },
            rows: [[[3, 3], { hidden: 1 }]],
            records: {
                filter: { f: { rect: [0, 0, 4, 0] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[1, 1]] } },
            },
        };
        expect(sorted(spec, sort([0, 0, 4, 0]))).toEqual(['0', '9', '1', '5', '3']);
    });

    test('makes no op for a range already in order, or on a sheet the book does not hold', () => {
        const book = workbookOf({ cells: { A1: 1, A2: 2 } });
        expect(deriveOps(reader(book), sort([0, 0, 1, 0]))).toEqual([]);
        expect(deriveOps(reader(book), sort([0, 0, 3, 0]))).toEqual([]);
        expect(deriveOps(reader(book), { ...sort([0, 0, 1, 0], false), sheet: 'gone' })).toEqual([]);
        expect(deriveOps(reader(book), sort([0, 0, 1, 0], false))).toEqual([
            { kind: 'reorder', sheet: 's1', rect: [0, 0, 1, 0], rows: true, order: [1, 0] },
        ]);
    });
});
