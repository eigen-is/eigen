import { describe, expect, test } from 'bun:test';
import { GRID_ROWS } from '@workspace/formula/text';
import type { Rect } from '@workspace/lib/sheets/ops';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Intent } from '../../../engine/book/derive';
import { deriveOps } from '../../../engine/book/derive';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';

type Sort = Extract<Intent, { kind: 'sort' }>;

const sort = (rect: Rect, ascending = true, column = rect[1]): Sort => ({
    kind: 'sort',
    sheet: 's1',
    rect,
    keys: [{ column, ascending }],
});

// A column's values down the rectangle once the sort's ops landed: the first key's, unless named.
function sorted(spec: SheetSpec, intent: Sort, column = intent.keys[0].column): unknown[] {
    const book = workbookOf(spec);
    applyOps(book, deriveOps(reader(book), intent));
    book.engine.recalc();
    const sheet = reader(book).sheet('s1');
    const [top, , bottom] = intent.rect;
    return Array.from({ length: bottom - top + 1 }, (_, at) => sheet?.display(top + at, column));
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

    test('leaves a row hidden by hand at the top and at the bottom edge of its range in place', () => {
        const spec: SheetSpec = {
            cells: { A1: 5, A2: 3, A3: 9, A4: 1, A5: 7, A6: 2 },
            rows: [
                [[0, 0], { hidden: 1 }],
                [[5, 5], { hidden: 1 }],
            ],
        };
        expect(sorted(spec, sort([0, 0, 5, 0]))).toEqual(['5', '1', '3', '7', '9', '2']);
        expect(sorted(spec, sort([0, 0, 5, 0], false))).toEqual(['5', '9', '7', '3', '1', '2']);
    });

    test('orders by a later key only the rows the keys before it tie, each key its own way', () => {
        const cells = { A1: 'b', B1: 1, A2: 'a', B2: 2, A3: 'b', B3: 3, A4: 'a', B4: 1, B5: 9 };
        const keys = (second: boolean) => [
            { column: 0, ascending: true },
            { column: 1, ascending: second },
        ];
        const by = (second: boolean): Sort => ({ ...sort([0, 0, 4, 1]), keys: keys(second) });
        expect(sorted({ cells }, by(true), 1)).toEqual(['1', '2', '1', '3', '9']);
        expect(sorted({ cells }, by(false), 1)).toEqual(['2', '1', '3', '1', '9']);
        // A blank in a later key goes last among the rows it ties with.
        const blanks = { A1: 1, A2: 1, B2: 'x', A3: 0, B3: 'y' };
        expect(sorted({ cells: blanks }, { ...sort([0, 0, 2, 1]), keys: keys(false) }, 1)).toEqual(['y', 'x', '']);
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

describe('engine/book/derive — a paste of values', () => {
    const values = (from: string): Extract<Intent, { kind: 'values' }> => ({
        kind: 'values',
        sheet: 's1',
        target: [0, 2, 3, 2],
        from,
        rows: [0, 1],
        columns: [0],
    });

    test('writes the computed values of the copied cells over the target, whatever sheet they are on', () => {
        const book = workbookOf({ cells: { C2: 'old' } }, { cells: { A1: '=1/3', A2: '=NA()' } });
        book.engine.recalc();
        expect(deriveOps(reader(book), values('s2'))).toEqual([
            {
                kind: 'input',
                sheet: 's1',
                cells: [
                    [0, 2, { v: 1 / 3 }],
                    [1, 2, { v: '#N/A', e: 1 }],
                    [2, 2, { v: 1 / 3 }],
                    [3, 2, { v: '#N/A', e: 1 }],
                ],
            },
        ]);
    });

    test('empties the target of empty cells, and makes no op once a sheet is gone', () => {
        const book = workbookOf({ cells: { C2: 'old' } });
        expect(deriveOps(reader(book), values('s1'))).toEqual([
            { kind: 'input', sheet: 's1', runs: [[[0, 2, 3, 2], null]] },
        ]);
        expect(deriveOps(reader(book), values('gone'))).toEqual([]);
        expect(deriveOps(reader(book), { ...values('s1'), sheet: 'gone' })).toEqual([]);
    });

    test('stops listing cells at the column that takes it past what a batch can hold', () => {
        const book = workbookOf({ cells: { A1: 1, A2: 2 } });
        const [op] = deriveOps(reader(book), { ...values('s1'), target: [0, 2, GRID_ROWS - 1, 5] });
        expect(op.kind === 'input' && op.cells?.length).toBe(2 * GRID_ROWS);
    });
});
