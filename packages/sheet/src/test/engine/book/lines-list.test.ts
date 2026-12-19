import { describe, expect, test } from 'bun:test';
import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import type { CellAttrs, LinesOp, Op, Span } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import { Refusal } from '@workspace/lib/sheets/refusal';
import type { ListedSheet } from '@workspace/lib/test/sheet-runs';
import { bookFrom } from '@workspace/lib/test/sheet-runs';
import { applyOps } from '../../../engine/book/apply-ops';
import { shiftOps } from '../../../engine/book/shift-ops';
import { Workbook } from '../../../engine/book/workbook';
import { inputOp } from '../../book';
import { tickBox } from '../../state/factories/validations';
import type { Book } from './book-fixtures';
import { bytes } from './bytes';
import { expectReads, modelAfter, modelOf } from './model';

const LAST_ROW = GRID_ROWS - 1;
const BOLD: CellAttrs = { bl: 1 };
const RED: CellAttrs = { fc: '#ff0000' };

function sheetOf(id: string, part: Partial<ListedSheet> = {}): ListedSheet {
    return {
        id,
        fields: { name: id, order: id },
        cells: [],
        looks: [],
        bands: [],
        rows: [],
        columns: [],
        records: {},
        ...part,
    };
}

function bookOf(...sheets: ListedSheet[]): Book {
    return bookFrom({ g: 1, now: 45_000.5, seed: 7, computed: false, sheets });
}

function lines(rows: boolean, insert: boolean, spans: Span[], like?: 'before' | 'after', sheet = 'a'): LinesOp {
    return { kind: 'lines', sheet, rows, insert, spans, ...(like && { like }) };
}

// The spans as so many ops of one span each: deleted from the last, inserted from the first.
function oneByOne({ spans, ...op }: LinesOp): LinesOp[] {
    return (op.insert ? spans : spans.toReversed()).map((span) => ({ ...op, spans: [span] }));
}

// Lands the op on a book of the content and holds it to the model, which applies the spans one by one, and to a book
// that lands them as so many ops. Its inverse passes the door and restores the bytes, and the inverse of that the
// bytes after the op. Returns the inverse.
function landed(content: Book, op: LinesOp): Op[] {
    const book = new Workbook(content);
    const before = bytes(book);
    const model = modelOf(content);
    const expected = modelAfter(model, { now: content.now, seed: content.seed, ops: [op] });
    if (typeof expected === 'string') throw new Error(`the model refuses: ${expected}`);
    const inverse = applyOps(book, [op]);
    book.setClock(content.now, content.seed);
    expectReads(book, expected);
    const after = bytes(book);
    const stepped = new Workbook(content);
    applyOps(stepped, oneByOne(op));
    stepped.setClock(content.now, content.seed);
    expect(bytes(stepped)).toBe(after);
    const text = JSON.stringify({ g: content.g, now: content.now, seed: content.seed, ops: inverse });
    expect(readBatch(text)).toEqual(JSON.parse(text));
    const again = applyOps(book, inverse);
    book.setClock(content.now, content.seed);
    expect(bytes(book)).toBe(before);
    expectReads(book, model);
    applyOps(book, again);
    book.setClock(content.now, content.seed);
    expect(bytes(book)).toBe(after);
    return inverse;
}

function refusalOf(run: () => unknown): string | undefined {
    try {
        run();
    } catch (error) {
        if (error instanceof Refusal) return error.key;
        throw error;
    }
    return undefined;
}

// Twelve rows of values in column A, formulas over them in column C, looks, keys and records among them.
const FULL = () =>
    bookOf(
        sheetOf('a', {
            cells: [
                ...Array.from({ length: 12 }, (_, row): [number, number, { v: number }] => [row, 0, { v: row + 1 }]),
                [0, 2, { f: '=SUM(R1C1:R12C1)' }],
                [1, 2, { f: '=R11C1+R5C1' }],
                [3, 2, { f: '=SUM(R3C1:R4C1)' }],
                [7, 2, { f: '=R[3]C[-2]+R[-5]C[-2]' }],
                [11, 2, { f: '=SUM(R[-9]C[-2]:RC[-2])' }],
            ],
            looks: [BOLD, RED],
            bands: [0, 4, 0, 0, 2, 1, 4, 2, 9, 0],
            rows: [
                [[2, 3], { size: 40, custom: 1 }],
                [[9, 9], { hidden: 1 }],
            ],
            records: {
                merge: { m: { rect: [8, 4, 10, 5] }, n: { rect: [2, 6, 3, 6] } },
                comment: { c: { row: 9, column: 0 }, d: { row: 6, column: 0 } },
                validation: {
                    v: {
                        ranges: [[1, 3, 11, 3]],
                        order: 'a0',
                        rule: tickBox('1', '0'),
                    },
                },
            },
        }),
        sheetOf('b', { cells: [[0, 0, { f: '=SUM([a]!R1C1:R10C1)+[a]!R10C1' }]] }),
    );

describe('engine/book/apply-lines — many spans in one op', () => {
    test('rows 3 to 4 and row 10 deleted: one op, undone by one insert of the same spans and what the rows held', () => {
        const op = lines(true, false, [
            [2, 3],
            [9, 9],
        ]);
        const inverse = landed(FULL(), op);
        expect(inverse[0]).toEqual({ ...op, insert: true, like: 'before' });
        expect(inverse.filter((back) => back.kind === 'lines')).toHaveLength(1);
        // The looks and keys the rows wore, their cells, the records the delete cut, and the texts it broke.
        expect([...new Set(inverse.map((back) => back.kind))]).toEqual(['lines', 'format', 'input', 'record']);
        const book = new Workbook(FULL());
        applyOps(book, [op]);
        const handle = book.sheets.get('a');
        expect(handle).toBeDefined();
        expect(book.engine.formulaOf('a', 0, 2)).toBe('=SUM(R1C1:R9C1)');
        // Row 11 moved by three, row 5 by two.
        expect(book.engine.formulaOf('a', 1, 2)).toBe('=R8C1+R3C1');
        // The host on row 8 moved to row 6: its target on row 11 by three, the one on row 3 is gone.
        expect(book.engine.formulaOf('a', 5, 2)).toBe('=R[2]C[-2]+#REF!');
        expect(book.engine.formulaOf('b', 0, 0)).toBe('=SUM([a]!R1C1:R7C1)+[a]!#REF!');
        // The merge over rows 9 to 11 lost its middle row; the one on the deleted rows and both comments' rows follow.
        expect(book.records.records('a', 'merge').get('m')).toEqual({ rect: [6, 4, 7, 5] });
        expect(book.records.records('a', 'merge').has('n')).toBe(false);
        expect(book.records.records('a', 'comment').has('c')).toBe(false);
        expect(book.records.records('a', 'comment').get('d')).toEqual({ row: 4, column: 0 });
    });

    test('a record cut by the second span alone goes, and comes back with the undo', () => {
        const content = bookOf(sheetOf('a', { records: { merge: { m: { rect: [20, 0, 21, 0] } } } }));
        const inverse = landed(
            content,
            lines(true, false, [
                [3, 5],
                [21, 21],
            ]),
        );
        expect(inverse.at(-1)).toEqual({
            kind: 'record',
            sheet: 'a',
            type: 'merge',
            id: 'm',
            set: { rect: [20, 0, 21, 0] },
            whole: 1,
        });
    });

    test.each<['before' | 'after' | undefined]>([['before'], ['after'], [undefined]])(
        'rows inserted as three spans, like %s',
        (like) => {
            const op = lines(
                true,
                true,
                [
                    [0, 1],
                    [4, 4],
                    [9, 11],
                ],
                like,
            );
            const inverse = landed(FULL(), op);
            expect(inverse).toEqual([{ ...op, insert: false, like: undefined }].map(({ like: _, ...back }) => back));
        },
    );

    test('columns: spans deleted and inserted across bands', () => {
        const content = bookOf(
            sheetOf('a', {
                cells: [
                    [0, 0, { v: 1 }],
                    [0, 3, { v: 2 }],
                    [0, 5, { f: '=SUM(R1C1:R1C5)' }],
                    [1, 7, { f: '=RC[-7]+RC[-4]' }],
                ],
                looks: [BOLD, RED],
                bands: [0, 1, 0, 0, 2, 1, 0, 1, 4, 1, 0, 2, 6, 1, 0, 0],
                columns: [[[3, 4], { size: 120 }]],
            }),
        );
        landed(
            content,
            lines(false, false, [
                [1, 1],
                [3, 4],
            ]),
        );
        landed(
            content,
            lines(
                false,
                true,
                [
                    [0, 0],
                    [3, 4],
                    [GRID_COLUMNS - 9, GRID_COLUMNS - 8],
                ],
                'after',
            ),
        );
    });

    test('every other row of a block, and a span to the last row of the grid', () => {
        landed(
            FULL(),
            lines(
                true,
                false,
                Array.from({ length: 6 }, (_, at): Span => [2 * at, 2 * at]),
            ),
        );
        landed(
            FULL(),
            lines(true, false, [
                [1, 1],
                [5, LAST_ROW],
            ]),
        );
    });

    test('a list is refused whole when one span is: nothing of the spans before it lands', () => {
        const content = bookOf(sheetOf('a', { cells: [[LAST_ROW - 3, 0, { v: 'end' }]] }));
        const book = new Workbook(content);
        const before = bytes(book);
        // Two rows fit under the last cell, and the third span would push it off the grid.
        const fits = lines(true, true, [
            [0, 0],
            [5, 5],
        ]);
        const pushes = lines(true, true, [
            [0, 0],
            [5, 5],
            [9, 10],
        ]);
        expect(refusalOf(() => applyOps(book, [pushes]))).toBe('grid-end');
        expect(bytes(book)).toBe(before);
        expect(refusalOf(() => applyOps(new Workbook(content), oneByOne(pushes)))).toBe('grid-end');
        expect(refusalOf(() => applyOps(book, [fits]))).toBeUndefined();
    });

    test('an op on a sheet a peer deleted is skipped alone', () => {
        const book = new Workbook(FULL());
        const before = bytes(book);
        expect(applyOps(book, [lines(true, false, [[1, 2]], undefined, 'gone')])).toEqual([]);
        expect(bytes(book)).toBe(before);
    });
});

describe('engine/book/shift-ops — an undo entry against a peer’s op of many spans', () => {
    const peer = lines(true, false, [
        [2, 3],
        [9, 9],
    ]);

    test('a typed cell follows its row, a run is cut to the rows that stay, a hidden span closes up', () => {
        const entry: Op[] = [
            inputOp('a', {
                cells: [
                    [11, 0, { v: 'kept' }],
                    [9, 0, { v: 'gone' }],
                ],
            }),
            inputOp('a', { runs: [[[1, 1, 10, 1], { v: 7 }]] }),
            {
                kind: 'format',
                sheet: 'a',
                lines: 'rows',
                spans: [
                    [0, 1],
                    [4, 8],
                ],
                set: { hidden: 1 },
            },
        ];
        expect(shiftOps(entry, peer)).toEqual([
            inputOp('a', { cells: [[8, 0, { v: 'kept' }]] }),
            inputOp('a', { runs: [[[1, 1, 7, 1], { v: 7 }]] }),
            // Rows 5 to 9 stand right under rows 1 to 2 now: two spans that touch are one.
            { kind: 'format', sheet: 'a', lines: 'rows', spans: [[0, 6]], set: { hidden: 1 } },
        ]);
    });

    test('against an insert, a run and a span part around every new row', () => {
        const entry: Op[] = [
            inputOp('a', { runs: [[[1, 1, 10, 1], { v: 7 }]] }),
            { kind: 'format', sheet: 'a', lines: 'rows', spans: [[0, 4]], clear: ['hidden'] },
        ];
        expect(shiftOps(entry, { ...peer, insert: true })).toEqual([
            inputOp('a', {
                runs: [
                    [[1, 1, 1, 1], { v: 7 }],
                    [[4, 1, 8, 1], { v: 7 }],
                    [[10, 1, 13, 1], { v: 7 }],
                ],
            }),
            {
                kind: 'format',
                sheet: 'a',
                lines: 'rows',
                spans: [
                    [0, 1],
                    [4, 6],
                ],
                clear: ['hidden'],
            },
        ]);
    });

    test('a formula of the entry reads through all the spans at once', () => {
        const entry: Op[] = [inputOp('b', { cells: [[0, 0, { f: '=SUM([a]!R1C1:R12C1)+[a]!R11C1' }]] })];
        expect(shiftOps(entry, peer)).toEqual([
            inputOp('b', { cells: [[0, 0, { f: '=SUM([a]!R1C1:R9C1)+[a]!R8C1' }]] }),
        ]);
    });
});
