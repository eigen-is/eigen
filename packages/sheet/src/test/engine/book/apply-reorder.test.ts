import { describe, expect, test } from 'bun:test';
import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import { MAX_BATCH_JSON } from '@workspace/lib/sheets/limits';
import type { Batch, Op, ReorderOp } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import { Refusal } from '@workspace/lib/sheets/refusal';
import type { ListedSheet } from '@workspace/lib/test/sheet-runs';
import { bookFrom } from '@workspace/lib/test/sheet-runs';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Workbook } from '../../../engine/book/workbook';
import { Workbook as Book } from '../../../engine/book/workbook';
import { reader, workbookOf } from '../../book';
import { DrawnCases, seedChunks } from '../../seeds';
import { lawSteps } from './apply-laws';
import { batchOf, randomAnyOp, randomBookContent, randomReorderOp } from './batches';
import type { Random } from './book-fixtures';
import { randomOf } from './book-fixtures';
import { bytes } from './bytes';
import type { Model } from './model';

const SIDE = { style: 1, color: '#000000' };
const reorder = (rect: ReorderOp['rect'], order: number[], rows = true): ReorderOp => ({
    kind: 'reorder',
    sheet: 's1',
    rect,
    rows,
    order,
});

// What every cell of a rectangle shows and wears, row by row.
function grid(book: Workbook, [top, left, bottom, right]: ReorderOp['rect']) {
    const sheet = reader(book).sheet('s1');
    if (!sheet) throw new Error('no sheet');
    return Array.from({ length: bottom - top + 1 }, (_, r) =>
        Array.from({ length: right - left + 1 }, (_, c) => [
            sheet.display(top + r, left + c),
            sheet.formula(top + r, left + c),
            sheet.look(top + r, left + c),
            sheet.content(top + r, left + c)?.link,
        ]),
    );
}

describe('engine/book/apply-reorder — what a reorder writes', () => {
    test('each row of the rectangle takes the row its order names: content, look, link, and the cells outside stay', () => {
        const book = workbookOf({
            cells: {
                A1: 'one',
                B1: 1,
                A2: 'two',
                B2: { v: 'x', link: { type: 'webpage', address: 'https://eigen.is' } },
                A3: 'three',
                B3: 3,
                C2: 'outside',
            },
            looks: [['A2', { bl: 1 }]],
        });
        const before = grid(book, [0, 0, 2, 1]);
        applyOps(book, [reorder([0, 0, 2, 1], [2, 0, 1])]);
        book.engine.recalc();
        expect(grid(book, [0, 0, 2, 1])).toEqual([before[2], before[0], before[1]]);
        expect(reader(book).sheet('s1')?.display(1, 2)).toBe('outside');
    });

    test('a column order moves columns, and a cell that lands on an empty place empties the one it left', () => {
        const book = workbookOf({ cells: { A1: 1, C1: 3, A2: 'a' } });
        applyOps(book, [reorder([0, 0, 1, 2], [2, 1, 0], false)]);
        const sheet = reader(book).sheet('s1');
        expect([sheet?.value(0, 0), sheet?.value(0, 2), sheet?.value(1, 0), sheet?.value(1, 2)]).toEqual([
            3,
            1,
            null,
            'a',
        ]);
    });

    test('a formula keeps its stored key, so it reads the cells beside where it lands, as Excel sorts', () => {
        const book = workbookOf({ cells: { A1: 10, B1: '=A1*2', A2: 20, B2: '=A2*2' } });
        applyOps(book, [reorder([0, 1, 1, 1], [1, 0])]);
        book.engine.recalc();
        const sheet = reader(book).sheet('s1');
        expect([sheet?.formula(0, 1), sheet?.value(0, 1), sheet?.formula(1, 1), sheet?.value(1, 1)]).toEqual([
            '=A1*2',
            20,
            '=A2*2',
            40,
        ]);
    });

    test('a formula outside that reads the rectangle keeps its address and reads what lands there', () => {
        const book = workbookOf({ cells: { A1: 1, A2: 2, C1: '=A1' } });
        applyOps(book, [reorder([0, 0, 1, 0], [1, 0])]);
        book.engine.recalc();
        expect(reader(book).sheet('s1')?.value(0, 2)).toBe(2);
    });

    test('borders stay with the place while the rest of the look goes along', () => {
        const book = workbookOf({
            cells: { A1: 1, A2: 2 },
            looks: [
                ['A1', { bl: 1, bdb: SIDE }],
                ['A2', { it: 1 }],
            ],
        });
        applyOps(book, [reorder([0, 0, 1, 0], [1, 0])]);
        const sheet = reader(book).sheet('s1');
        expect(sheet?.look(0, 0)).toEqual({ it: 1, bdb: SIDE });
        expect(sheet?.look(1, 0)).toEqual({ bl: 1 });
    });

    test('a comment goes with its cell; a merge it touches refuses it and leaves the book as it was', () => {
        const book = workbookOf({
            cells: { A1: 1, A2: 2 },
            records: { comment: { c1: { row: 0, column: 0 } } },
            merges: ['D5:E5'],
        });
        applyOps(book, [reorder([0, 0, 1, 0], [1, 0])]);
        expect(reader(book).sheet('s1')?.comments(1, 0)).toEqual(['c1']);
        const before = bytes(book);
        expect(() => applyOps(book, [reorder([3, 3, 5, 3], [2, 1, 0])])).toThrow(Refusal);
        expect(bytes(book)).toBe(before);
    });

    test('its inverse is the inverse order, and a reorder, its undo and its redo return the bytes', () => {
        const book = workbookOf({
            cells: { A1: 'a', A2: 'b', A3: 'c', B1: '=A1&"!"' },
            looks: [['A3', { bg: '#eee' }]],
        });
        const before = bytes(book);
        const op = reorder([0, 0, 2, 1], [1, 2, 0]);
        const inverse = applyOps(book, [op]);
        expect(inverse).toEqual([reorder([0, 0, 2, 1], [2, 0, 1])]);
        const after = bytes(book);
        const again = applyOps(book, inverse);
        expect(bytes(book)).toBe(before);
        applyOps(book, again);
        expect(bytes(book)).toBe(after);
    });

    test('a reorder on a sheet the book does not hold is skipped alone', () => {
        const book = workbookOf({ cells: { A1: 1 } });
        expect(applyOps(book, [{ ...reorder([0, 0, 1, 0], [1, 0]), sheet: 'gone' }])).toEqual([]);
    });
});

describe('engine/book/apply-reorder — the bound', () => {
    // Every column its own band, bold down to a row of its own: a reorder of rows cuts every band at every stretch.
    const banded = (lines: number) => {
        const bands = Array.from({ length: GRID_COLUMNS }, (_, column) => [column, 2, 0, 1, 1 + (column % lines), 0]);
        const fields = { name: 'Sheet1', order: 'a0' };
        const sheet: ListedSheet = {
            id: 's1',
            fields,
            cells: [],
            looks: [{ bl: 1 }],
            bands: bands.flat(),
            rows: [],
            columns: [],
            records: {},
        };
        return new Book(bookFrom({ g: 0, now: 45_000, seed: 1, computed: true, sheets: [sheet] }));
    };

    test('a reorder whose looks could pass twice the format limit is refused before its first write', () => {
        const book = banded(1_000);
        const before = bytes(book);
        const order = Array.from({ length: 1_000 }, (_, at) => (at % 2 === 0 ? at + 1 : at - 1));
        expect(() => applyOps(book, [reorder([0, 0, 999, GRID_COLUMNS - 1], order)])).toThrow(Refusal);
        expect(bytes(book)).toBe(before);
    });

    test(`a forged batch of reorders at the bound over ${GRID_COLUMNS} column bands is read and refused before its first write`, () => {
        const book = banded(4_096);
        const order = Array.from({ length: 4_096 }, (_, at) => 4_095 - at);
        const op = reorder([0, 0, 4_095, GRID_COLUMNS - 1], order);
        const ops: Op[] = Array.from({ length: Math.floor(MAX_BATCH_JSON / JSON.stringify(op).length) }, () => op);
        const text = JSON.stringify({ g: 0, now: 45_000, seed: 1, ops });
        const batch = readBatch(text);
        expect(batch?.ops.length).toBe(ops.length);
        // Refused at the first op, before its first write.
        const before = bytes(book);
        expect(() => applyOps(book, batch?.ops ?? [])).toThrow(Refusal);
        expect(bytes(book)).toBe(before);
    });

    test('a reorder of a whole column of plain rows writes no band', () => {
        const book = workbookOf({ cells: { A1: 1, A2: 2 } });
        const order = Array.from({ length: GRID_ROWS }, (_, at) => GRID_ROWS - 1 - at);
        applyOps(book, [reorder([0, 0, GRID_ROWS - 1, 0], order)]);
        const sheet = reader(book).sheet('s1');
        expect([sheet?.value(GRID_ROWS - 1, 0), sheet?.value(GRID_ROWS - 2, 0), sheet?.value(0, 0)]).toEqual([
            1,
            2,
            null,
        ]);
        expect(book.weight().runs).toBe(0);
    });
});

describe('engine/book/apply-reorder — the laws over random books and batches of reorders among every kind', () => {
    const drawn = new DrawnCases();
    const draw = (random: Random, model: Model): Batch =>
        batchOf(random, model, (r, m) => (r() < 0.6 ? randomReorderOp(r, m) : randomAnyOp(r, m)), 3);

    test.each(seedChunks(150, 50))('LAW 1, LAW 2, law 6 and law 8, seeds %i to %i', (first, last) => {
        for (let seed = first; seed <= last; seed += 1) {
            const random = randomOf(seed);
            for (const step of lawSteps(random, randomBookContent(random), 6, draw)) {
                drawn.count(step.refused ? `refused ${step.refused}` : 'landed');
                if (step.refused) continue;
                for (const op of step.batch.ops) {
                    drawn.count(op.kind === 'reorder' ? `reorder ${op.rows ? 'rows' : 'columns'}` : op.kind);
                }
            }
        }
    });

    test('the seeds above drew every case', () => {
        const floors = {
            format: 47,
            input: 71,
            landed: 369,
            lines: 31,
            move: 28,
            record: 66,
            'refused grid-end': 5,
            'refused id-in-use': 2,
            'refused merge-cut': 63,
            'refused merge-overlap': 8,
            'reorder columns': 127,
            'reorder rows': 311,
            sheet: 27,
        };
        expect(drawn.short(floors)).toEqual([]);
    });
});
