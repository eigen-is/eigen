import { describe, expect, test } from 'bun:test';
import { GRID_ROWS, MAX_STORED_LENGTH } from '@workspace/formula/text';
import type { CellAttrs, FormatOp, InputOp, LinesOp, Op, RecordOp, Rect, Span } from '@workspace/lib/sheets/ops';
import { Refusal } from '@workspace/lib/sheets/refusal';
import type { CellLink } from '@workspace/lib/sheets/types';
import type { ListedSheet } from '@workspace/lib/test/sheet-runs';
import { bookFrom } from '@workspace/lib/test/sheet-runs';
import { textContent } from '../../../engine/book/apply-input';
import { applyOps } from '../../../engine/book/apply-ops';
import { shiftOps } from '../../../engine/book/shift-ops';
import { Workbook } from '../../../engine/book/workbook';
import type { InputParts } from '../../book';
import { inputOp } from '../../book';
import { DrawnCases, seedChunks } from '../../seeds';
import { sourceRule } from '../../state/factories/validations';
import {
    randomBookContent,
    randomFormatOp,
    randomInputOp,
    randomLineReaderOp,
    randomLinesOp,
    randomRecordOp,
    someSheet,
} from './batches';
import type { Book, Random } from './book-fixtures';
import { below, randomOf } from './book-fixtures';
import { bytes } from './bytes';
import type { Model } from './model';
import { modelOf } from './model';
import { chartData, chartOf, formulaRule, keyOfRule, ref } from './records-fixtures';

const LAST_ROW = GRID_ROWS - 1;

function lines(rows: boolean, insert: boolean, index: number, count = 1, sheet = 'a', like?: number): LinesOp {
    const beside = like === undefined ? undefined : like === index ? 'after' : 'before';
    return { kind: 'lines', sheet, rows, insert, spans: [[index, index + count - 1]], ...(beside && { like: beside }) };
}

function sheetOf(id: string, order: string, part: Partial<ListedSheet> = {}): ListedSheet {
    const fields = { name: id, order };
    return { id, fields, cells: [], looks: [], bands: [], rows: [], columns: [], records: {}, ...part };
}

function twoSheets(): Book {
    const cells: ListedSheet['cells'] = [];
    for (let row = 0; row < 12; row += 1) cells.push([row, 0, { v: row }]);
    return bookFrom({
        g: 1,
        now: 45_000,
        seed: 3,
        computed: false,
        sheets: [sheetOf('a', 'a0', { cells }), sheetOf('b', 'a1', { cells })],
    });
}

// Whether the ops landed: a refusal leaves the book as it was.
function lands(book: Workbook, ops: readonly Op[]): boolean {
    try {
        applyOps(book, ops);
        return true;
    } catch (error) {
        if (error instanceof Refusal) return false;
        throw error;
    }
}

// The bytes of a book after the ops and then the edit, and after the edit and then the ops as shifted.
function bothOrders(content: Book, ops: readonly Op[], edit: LinesOp): [string, string] {
    const first = new Workbook(structuredClone(content));
    applyOps(first, ops);
    applyOps(first, [edit]);
    const second = new Workbook(structuredClone(content));
    applyOps(second, [edit]);
    applyOps(second, shiftOps(ops, edit) ?? []);
    return [bytes(first), bytes(second)];
}

function expectSame(content: Book, ops: readonly Op[], edit: LinesOp): void {
    const [first, second] = bothOrders(content, ops, edit);
    expect(second).toBe(first);
}

const input = (cells: InputParts['cells'], sheet = 'a'): InputOp => inputOp(sheet, { cells });
const fill = (runs: InputParts['runs'], sheet = 'a'): InputOp => inputOp(sheet, { runs });

describe('engine/book/shift-ops — shiftOps', () => {
    describe('an entry with no shifted form', () => {
        test.each<[string, Op]>([
            ['lines', lines(true, true, 2)],
            ['move', { kind: 'move', sheet: 'a', from: [0, 0, 1, 1], toSheet: 'a', toRow: 4, toColumn: 4 }],
            ['sheet', { kind: 'sheet', delete: ['b'] }],
        ])('an entry that holds a %s op is null', (_, op) => {
            expect(shiftOps([input([[0, 0, { v: 1 }]]), op], lines(true, true, 2))).toBeNull();
        });

        test('an entry whose every target is deleted is null', () => {
            const ops: Op[] = [
                input([[3, 0, { v: 1 }]]),
                { kind: 'format', sheet: 'a', ranges: [[3, 0, 4, 2]], set: { bl: 1 } },
                { kind: 'format', sheet: 'a', lines: 'rows', spans: [[4, 4]], set: { size: 30 } },
                { kind: 'record', sheet: 'a', type: 'comment', id: 'c', set: { row: 3, column: 1 }, whole: 1 },
            ];
            expect(shiftOps(ops, lines(true, false, 3, 2))).toBeNull();
            expect(shiftOps(ops, lines(true, false, 3, 1))).toHaveLength(2);
        });

        // The insert takes the reference from row 9 to row 11, a digit more. Keeping the rest would undo half a step.
        test.each<[string, (f: string) => Op]>([
            ['a listed cell', (f) => input([[0, 2, { f }]])],
            ['a filled run', (f) => fill([[[0, 2, 1, 2], { f }]])],
            [
                'a conditional format',
                (f) => ({
                    kind: 'record',
                    sheet: 'a',
                    type: 'conditionalFormat',
                    id: 'r',
                    set: formulaRule([[0, 2, 1, 2]], f),
                    whole: 1,
                }),
            ],
        ])('an entry is null when the formula of %s would be too long to store', (_, holding) => {
            const formula = (length: number) => `="${'a'.repeat(length - '=""&R9C1'.length)}"&R9C1`;
            const entry = (length: number) => [input([[0, 0, { v: 1 }]]), holding(formula(length))];
            const edit = lines(true, true, 4, 2);
            expect(shiftOps(entry(MAX_STORED_LENGTH - 1), edit)).toHaveLength(2);
            expect(shiftOps(entry(MAX_STORED_LENGTH), edit)).toBeNull();
        });

        test('an entry of another sheet with no formula comes back as it is', () => {
            const ops: Op[] = [
                input([[3, 0, { v: 1 }]], 'b'),
                { kind: 'format', sheet: 'b', ranges: [[3, 0, 4, 2]], set: { bl: 1 } },
                { kind: 'record', sheet: 'b', type: 'merge', id: 'm', set: { rect: [3, 0, 4, 2] }, whole: 1 },
            ];
            expect(shiftOps(ops, lines(true, false, 0, 9))).toEqual(ops);
        });
    });

    describe('an input', () => {
        test('listed cells go where their lines go, and a cell on a deleted line leaves', () => {
            const op = input([
                [1, 0, { v: 1 }],
                [4, 0, { v: 4 }],
                [7, 0, null],
                [2, 3, { v: 9 }],
            ]);
            expect(shiftOps([op], lines(true, true, 4, 2))).toEqual([
                input([
                    [1, 0, { v: 1 }],
                    [6, 0, { v: 4 }],
                    [9, 0, null],
                    [2, 3, { v: 9 }],
                ]),
            ]);
            expect(shiftOps([op], lines(true, false, 2, 3))).toEqual([
                input([
                    [1, 0, { v: 1 }],
                    [4, 0, null],
                ]),
            ]);
            expect(shiftOps([op], lines(false, true, 1, 2))).toEqual([
                input([
                    [1, 0, { v: 1 }],
                    [4, 0, { v: 4 }],
                    [7, 0, null],
                    [2, 5, { v: 9 }],
                ]),
            ]);
            expectSame(twoSheets(), [op], lines(true, true, 4, 2));
            expectSame(twoSheets(), [op], lines(true, false, 2, 3));
        });

        test('a rectangle is split around inserted lines and clipped by deleted ones', () => {
            const op = fill([[[2, 1, 6, 2], { v: 7 }]]);
            expect(shiftOps([op], lines(true, true, 4, 3))).toEqual([
                fill([
                    [[2, 1, 3, 2], { v: 7 }],
                    [[7, 1, 9, 2], { v: 7 }],
                ]),
            ]);
            expect(shiftOps([op], lines(true, true, 2, 3))).toEqual([fill([[[5, 1, 9, 2], { v: 7 }]])]);
            expect(shiftOps([op], lines(true, false, 5, 4))).toEqual([fill([[[2, 1, 4, 2], { v: 7 }]])]);
            expect(shiftOps([op], lines(false, true, 2, 1))).toEqual([
                fill([
                    [[2, 1, 6, 1], { v: 7 }],
                    [[2, 3, 6, 3], { v: 7 }],
                ]),
            ]);
            expect(shiftOps([op], lines(true, false, 0, 9))).toBeNull();
            for (const edit of [lines(true, true, 4, 3), lines(true, false, 5, 4), lines(false, true, 2, 1)]) {
                expectSame(twoSheets(), [op], edit);
            }
        });

        test('a listed cell inside a run goes where its line goes and still wins over the run', () => {
            const op: InputOp = inputOp('a', { runs: [[[2, 1, 6, 2], { v: 7 }]], cells: [[4, 2, { v: 9 }]] });
            expect(shiftOps([op], lines(true, true, 3, 2))).toEqual([
                inputOp('a', {
                    runs: [
                        [[2, 1, 2, 2], { v: 7 }],
                        [[5, 1, 8, 2], { v: 7 }],
                    ],
                    cells: [[6, 2, { v: 9 }]],
                }),
            ]);
            for (const edit of [lines(true, true, 3, 2), lines(true, false, 3, 1), lines(false, true, 2, 1)]) {
                expectSame(twoSheets(), [op], edit);
            }
        });

        test('a rectangle to the last line does not reach the lines a delete lets in', () => {
            const op = fill([[[LAST_ROW - 3, 1, LAST_ROW, 1], { v: 7 }]]);
            expect(shiftOps([op], lines(true, false, 5, 2))).toEqual([
                fill([[[LAST_ROW - 5, 1, LAST_ROW - 2, 1], { v: 7 }]]),
            ]);
            expectSame(twoSheets(), [op], lines(true, false, 5, 2));
        });

        test('a formula is rewritten with its own cell as host, on the edited sheet and on another', () => {
            const ops = [
                input([
                    [5, 2, { f: '=R[-2]C[-2]+R1C1' }],
                    [6, 2, { f: '=SUM(R2C1:R9C1)', link: { type: 'webpage', address: 'https://eigen.is' } }],
                ]),
                input([[5, 2, { f: '=[a]!R[1]C[-2]*2' }]], 'b'),
            ];
            // Rows inserted between the formula and what it reads: the offset grows, and the other sheet's key too.
            expect(shiftOps(ops, lines(true, true, 4, 2))).toEqual([
                input([
                    [7, 2, { f: '=R[-4]C[-2]+R1C1' }],
                    [8, 2, { f: '=SUM(R2C1:R11C1)', link: { type: 'webpage', address: 'https://eigen.is' } }],
                ]),
                input([[5, 2, { f: '=[a]!R[3]C[-2]*2' }]], 'b'),
            ]);
            for (const edit of [lines(true, true, 4, 2), lines(true, false, 3, 1), lines(true, false, 6, 3)]) {
                expectSame(twoSheets(), ops, edit);
            }
        });

        test('a filled formula is cut where its outcome differs along the lines', () => {
            // Each cell reads the cell two rows up: the rows below the insert read across it.
            const op = fill([[[4, 2, 9, 3], { f: '=R[-2]C1+1' }]]);
            const shifted = shiftOps([op], lines(true, true, 6, 1));
            expect(shifted).toEqual([
                fill([
                    [[4, 2, 5, 3], { f: '=R[-2]C1+1' }],
                    [[7, 2, 8, 3], { f: '=R[-3]C1+1' }],
                    [[9, 2, 10, 3], { f: '=R[-2]C1+1' }],
                ]),
            ]);
            expectSame(twoSheets(), [op], lines(true, true, 6, 1));
            expectSame(twoSheets(), [op], lines(true, false, 5, 2));
            // On another sheet the block stays where it is and is cut the same way.
            const other = fill([[[4, 2, 9, 3], { f: '=[a]!R[-2]C1+1' }]], 'b');
            expect(shiftOps([other], lines(true, true, 6, 1))).toEqual([
                fill(
                    [
                        [[4, 2, 7, 3], { f: '=[a]!R[-2]C1+1' }],
                        [[8, 2, 9, 3], { f: '=[a]!R[-1]C1+1' }],
                    ],
                    'b',
                ),
            ]);
            expectSame(twoSheets(), [other], lines(true, true, 6, 1));
            expectSame(twoSheets(), [other], lines(true, false, 5, 2));
        });
    });

    describe('a format', () => {
        test('(b) a rectangle an insert cuts becomes two, and the new lines are not in it', () => {
            const op: Op = { kind: 'format', sheet: 'a', ranges: [[2, 1, 6, 2]], set: { bl: 1 } };
            const edit = lines(true, true, 4, 2, 'a', 3);
            expect(shiftOps([op], edit)).toEqual([
                {
                    kind: 'format',
                    sheet: 'a',
                    ranges: [
                        [2, 1, 3, 2],
                        [6, 1, 8, 2],
                    ],
                    set: { bl: 1 },
                },
            ]);
            const first = new Workbook(twoSheets());
            applyOps(first, [op, edit]);
            const second = new Workbook(twoSheets());
            applyOps(second, [edit, ...(shiftOps([op], edit) ?? [])]);
            // The new lines took the bold of the line they are like only where the format came first.
            expect(bytes(second)).not.toBe(bytes(first));
            const back = lines(true, false, 4, 2);
            applyOps(first, [back]);
            applyOps(second, [back]);
            expect(bytes(second)).toBe(bytes(first));
        });

        test('rectangles are clipped by a delete, and one to the last line still reaches it', () => {
            const op: Op = {
                kind: 'format',
                sheet: 'a',
                ranges: [
                    [2, 1, 6, 2],
                    [0, 4, LAST_ROW, 4],
                    [3, 6, 4, 6],
                ],
                clear: ['bg'],
                set: { it: 1 },
            };
            expect(shiftOps([op], lines(true, false, 3, 2))).toEqual([
                {
                    ...op,
                    ranges: [
                        [2, 1, 4, 2],
                        [0, 4, LAST_ROW, 4],
                    ],
                },
            ]);
            expectSame(twoSheets(), [op], lines(true, false, 3, 2));
            expectSame(twoSheets(), [op], lines(false, false, 2, 3));
            expectSame(twoSheets(), [op], lines(true, true, 8, 2));
        });

        test('line spans along the edited axis are split and clipped, and the other axis stays', () => {
            const rows: Op = { kind: 'format', sheet: 'a', lines: 'rows', spans: [[2, 6]], set: { size: 30 } };
            const columns: Op = { kind: 'format', sheet: 'a', lines: 'columns', spans: [[2, 6]], set: { hidden: 1 } };
            expect(shiftOps([rows, columns], lines(true, true, 4, 2))).toEqual([
                {
                    ...rows,
                    spans: [
                        [2, 3],
                        [6, 8],
                    ],
                },
                columns,
            ]);
            expect(shiftOps([rows, columns], lines(false, false, 5, 9))).toEqual([
                rows,
                { ...columns, spans: [[2, 4]] },
            ]);
            for (const edit of [lines(true, true, 4, 2), lines(false, false, 5, 9), lines(true, false, 0, 4)]) {
                expectSame(twoSheets(), [rows, columns], edit);
            }
            // The lines a delete lets in at the grid's end hold no key, so a span to the last line does not reach them.
            const last: Op = { ...rows, spans: [[LAST_ROW - 3, LAST_ROW]] };
            expect(shiftOps([last], lines(true, false, 5, 2))).toEqual([
                { ...rows, spans: [[LAST_ROW - 5, LAST_ROW - 2]] },
            ]);
            expectSame(twoSheets(), [last], lines(true, false, 5, 2));
        });
    });

    describe('a record op', () => {
        const merge = (rect: [number, number, number, number]): RecordOp => ({
            kind: 'record',
            sheet: 'a',
            type: 'merge',
            id: 'm',
            set: { rect },
            whole: 1,
        });

        test('(c) a range grows when the insert is inside it, where a rectangle of cells is split', () => {
            expect(shiftOps([merge([2, 1, 6, 2])], lines(true, true, 4, 2))).toEqual([merge([2, 1, 8, 2])]);
            expectSame(twoSheets(), [merge([2, 1, 6, 2])], lines(true, true, 4, 2));
            expectSame(twoSheets(), [merge([2, 1, 6, 2])], lines(true, false, 4, 1));
        });

        test('a record that is gone drops its op, and an op that deletes stays', () => {
            const gone: RecordOp = { kind: 'record', sheet: 'a', type: 'merge', id: 'm' };
            expect(shiftOps([merge([2, 1, 3, 2]), gone], lines(true, false, 2, 2))).toEqual([gone]);
            // A merge the delete cuts to one cell is a merge no more, as the store has it.
            expect(shiftOps([merge([2, 1, 3, 1])], lines(true, false, 2, 1))).toBeNull();
        });

        test('each field goes where the store puts that record', () => {
            const ops: RecordOp[] = [
                { kind: 'record', sheet: 'a', type: 'sheet', id: 'a', set: { frozenRows: 3, color: '#123456' } },
                { kind: 'record', sheet: 'a', type: 'filter', id: 'f', set: { rect: [1, 0, LAST_ROW, 3] } },
                {
                    kind: 'record',
                    sheet: 'a',
                    type: 'filterColumn',
                    id: 'k',
                    set: {
                        rows: [
                            [2, 3],
                            [5, 6],
                        ],
                    },
                },
                { kind: 'record', sheet: 'a', type: 'comment', id: 'c', set: { row: 5 } },
                { kind: 'record', sheet: 'a', type: 'validation', id: 'v', set: { ranges: [[0, 1, LAST_ROW, 1]] } },
                { kind: 'record', sheet: 'a', type: 'image', id: 'i', set: { x: 4 } },
            ];
            expect(shiftOps(ops, lines(true, true, 2, 2))).toEqual([
                { kind: 'record', sheet: 'a', type: 'sheet', id: 'a', set: { frozenRows: 5, color: '#123456' } },
                { kind: 'record', sheet: 'a', type: 'filter', id: 'f', set: { rect: [1, 0, LAST_ROW, 3] } },
                {
                    kind: 'record',
                    sheet: 'a',
                    type: 'filterColumn',
                    id: 'k',
                    set: {
                        rows: [
                            [4, 5],
                            [7, 8],
                        ],
                    },
                },
                { kind: 'record', sheet: 'a', type: 'comment', id: 'c', set: { row: 7 } },
                { kind: 'record', sheet: 'a', type: 'validation', id: 'v', set: { ranges: [[0, 1, LAST_ROW, 1]] } },
                { kind: 'record', sheet: 'a', type: 'image', id: 'i', set: { x: 4 } },
            ]);
            // A delete that takes every frozen row clears the field, as the store does.
            expect(shiftOps([ops[0]], lines(true, false, 0, 4))).toEqual([
                { kind: 'record', sheet: 'a', type: 'sheet', id: 'a', set: { frozenRows: null, color: '#123456' } },
            ]);
            // A column edit moves a filter's column and leaves its rows.
            expect(shiftOps([ops[2], ops[3]], lines(false, true, 0, 2))).toEqual([ops[2], ops[3]]);
        });

        test('a rule’s formula and a chart’s refs follow the edited lines from any sheet', () => {
            const rule = (key: string, top: number): RecordOp => ({
                kind: 'record',
                sheet: 'b',
                type: 'conditionalFormat',
                id: 'r',
                set: formulaRule([[top, 0, top + 3, 0]], key),
                whole: 1,
            });
            const chart = (rows: [number, number]): RecordOp => ({
                kind: 'record',
                sheet: 'b',
                type: 'chart',
                id: 'g',
                set: chartOf({ categories: null, series: [{ id: 's', name: 'n', values: ref('a', rows, [0, 0]) }] }),
                whole: 1,
            });
            const shifted = shiftOps([rule('=[a]!R5C1>0', 2), chart([4, 8])], lines(true, true, 3, 2));
            expect(shifted).toHaveLength(2);
            const [ruled, charted] = shifted ?? [];
            expect(ruled.kind === 'record' && ruled.type === 'conditionalFormat' && keyOfRule(ruled.set)).toBe(
                keyOfRule(formulaRule([[2, 0, 5, 0]], '=[a]!R7C1>0')),
            );
            expect(
                charted.kind === 'record' && charted.type === 'chart' && charted.whole && chartData(charted.set),
            ).toEqual(
                chartData(
                    chartOf({ categories: null, series: [{ id: 's', name: 'n', values: ref('a', [6, 10], [0, 0]) }] }),
                ),
            );
            expectSame(twoSheets(), [rule('=[a]!R5C1>0', 2), chart([4, 8])], lines(true, true, 3, 2));
            expectSame(twoSheets(), [rule('=[a]!R5C1>0', 2), chart([4, 8])], lines(true, false, 5, 2));
        });

        test('a drop-down’s source follows the edited lines from any sheet, with or without the ranges in the op', () => {
            const made = (rows: [number, number]): RecordOp => ({
                kind: 'record',
                sheet: 'b',
                type: 'validation',
                id: 'v',
                set: { ranges: [[0, 2, 3, 2]], order: 'a0', rule: sourceRule('a', [rows[0], 0, rows[1], 0]) },
                whole: 1,
            });
            const changed = (source: Rect | null): RecordOp => ({
                kind: 'record',
                sheet: 'a',
                type: 'validation',
                id: 'w',
                set: { rule: sourceRule('a', source) },
            });
            expect(shiftOps([made([4, 8]), changed([4, 0, 8, 0])], lines(true, true, 3, 2))).toEqual([
                made([6, 10]),
                changed([6, 0, 10, 0]),
            ]);
            expect(shiftOps([changed([4, 0, 8, 0])], lines(true, false, 0, 9))).toEqual([changed(null)]);
            expectSame(twoSheets(), [made([4, 8])], lines(true, true, 3, 2));
            expectSame(twoSheets(), [made([4, 8])], lines(true, false, 5, 2));
        });
    });

    describe('a link to a range', () => {
        const linkTo = (rows: [number, number]): CellLink => ({
            type: 'range',
            ref: { sheet: 'a', rect: [rows[0], 0, rows[1], 0] },
        });
        const typed = (rows: [number, number], sheet = 'b'): InputOp =>
            inputOp(sheet, { cells: [[0, 2, { v: 'x', link: linkTo(rows) }]] });
        const formatted = (set?: CellAttrs & { link?: CellLink }, clear?: 'link'[]): FormatOp => ({
            kind: 'format',
            sheet: 'b',
            ranges: [[0, 3, 1, 3]],
            ...(set && { set }),
            ...(clear && { clear }),
        });

        test('follows the edited lines from any sheet, in an input and in a format', () => {
            const ops = [typed([4, 8]), formatted({ bl: 1, link: linkTo([4, 8]) })];
            expect(shiftOps(ops, lines(true, true, 3, 2))).toEqual([
                typed([6, 10]),
                formatted({ bl: 1, link: linkTo([6, 10]) }),
            ]);
            expect(shiftOps([typed([4, 8], 'a')], lines(true, false, 5, 2))).toEqual([typed([4, 6], 'a')]);
            expectSame(twoSheets(), ops, lines(true, true, 3, 2));
            expectSame(twoSheets(), ops, lines(true, false, 5, 2));
        });

        test('whose cells the edit takes is gone from the op, the cell keeping the rest', () => {
            const ops = [
                typed([4, 8]),
                formatted({ bl: 1, link: linkTo([4, 8]) }),
                formatted({ link: linkTo([4, 4]) }),
            ];
            expect(shiftOps(ops, lines(true, false, 4, 5))).toEqual([
                inputOp('b', { cells: [[0, 2, { v: 'x' }]] }),
                formatted({ bl: 1 }, ['link']),
                formatted(undefined, ['link']),
            ]);
            expect(
                shiftOps([inputOp('b', { cells: [[0, 2, { link: linkTo([4, 8]) }]] })], lines(true, false, 4, 5)),
            ).toEqual([inputOp('b', { cells: [[0, 2, null]] })]);
            expectSame(twoSheets(), ops, lines(true, false, 4, 5));
        });
    });

    describe('the laws, over random entries and edits', () => {
        const drawn = new DrawnCases();
        const moved = new Set<string>();
        // A key typed with a sheet's name is bound when it enters, and a rename binds the keys that wait for its name:
        // both read the sheet as it is then, which the shift of an op cannot know.
        const typedByName = (op: Op) => /'!R1C1\+1|"name":"Later"/.test(JSON.stringify(op));
        const draw = (random: Random, model: Model): Op => {
            for (let tries = 0; tries < 1000; tries += 1) {
                // Frozen lines among the first, where a line edit often moves them.
                if (random() < 0.1) {
                    const { id: sheet } = someSheet(random, model);
                    const set =
                        random() < 0.5 ? { frozenRows: 1 + below(random, 9) } : { frozenColumns: 1 + below(random, 5) };
                    return { kind: 'record', sheet, type: 'sheet', id: sheet, set };
                }
                // A column of the filter the sheet has: under another filter the book skips the op.
                const { id: sheet, records } = someSheet(random, model);
                const [filter] = records.filter.keys();
                if (filter !== undefined && random() < 0.1) {
                    const row = 1 + below(random, 9);
                    const rows: Span[] = [[row, row + 1]];
                    const set = { filter, column: below(random, 5), rows };
                    return { kind: 'record', sheet, type: 'filterColumn', id: `${sheet}k`, set, whole: 1 };
                }
                // One formula filled down lines, so an insert among them cuts the block, and where each reads a line
                // below, a delete does too.
                if (random() < 0.05) {
                    const [row, column] = [below(random, 6), below(random, 6)];
                    const f = random() < 0.5 ? '=RC[1]' : '=R[2]C[1]';
                    return inputOp(sheet, { runs: [[[row, column, row + 8, column], { f }]] });
                }
                const makes = [
                    randomInputOp,
                    randomFormatOp,
                    randomRecordOp,
                    randomRecordOp,
                    randomLineReaderOp,
                    randomLineReaderOp,
                ];
                const op = makes[below(random, makes.length)](random, model);
                if (!typedByName(op)) return op;
            }
            throw new Error('1,000 draws gave no op without the name of a sheet');
        };
        const sameRecord = (a: RecordOp, b: RecordOp) => a.sheet === b.sheet && a.type === b.type && a.id === b.id;
        // The ids of the records of an op's type on its sheet, none where the book has no such sheet.
        const idsBeside = ({ sheets, records }: Workbook, { sheet, type }: RecordOp) =>
            type === 'sheet' || !sheets.has(sheet) ? [] : [...records.records(sheet, type).keys()];
        const holds = (book: Workbook, op: RecordOp) => idsBeside(book, op).includes(op.id);
        const keys = (ops: readonly Op[]) =>
            ops.flatMap((op) =>
                op.kind === 'input'
                    ? [
                          ...(op.runs ?? []).map(([, content]) => content && textContent(op, content).f),
                          ...(op.cells ?? []).map(([, , content]) => content && textContent(op, content).f),
                      ]
                    : [],
            );

        test.each(seedChunks(600, 100))('the shifted ops land as if before the edit, seeds %i to %i', (from, to) => {
            for (let seed = from; seed <= to; seed += 1) {
                const random = randomOf(seed * 15_485_863);
                const content = randomBookContent(random);
                const model = modelOf(content);
                const ops = Array.from({ length: 1 + below(random, 6) }, () => draw(random, model));
                const edit = randomLinesOp(random, model);
                // Half the edits land among the first lines of the sheet of an op, where they move what it names.
                if ('sheet' in ops[0] && random() < 0.5) {
                    const top = below(random, 6);
                    edit.sheet = ops[0].sheet;
                    edit.spans = [[top, top + below(random, 2)]];
                }
                const first = new Workbook(structuredClone(content));
                const second = new Workbook(structuredClone(content));
                if (!lands(first, ops) || !lands(first, [edit]) || !lands(second, [edit])) continue;
                const shifted = shiftOps(ops, edit) ?? [];
                // The edit took a record where it stood, which an op before the edit had moved out of the way.
                const taken = ops.some(
                    (op) =>
                        op.kind === 'record' &&
                        op.type !== 'sheet' &&
                        op.set !== undefined &&
                        !op.whole &&
                        model.sheets.get(op.sheet)?.records[op.type].has(op.id) &&
                        !second.records.records(op.sheet, op.type).has(op.id),
                );
                applyOps(second, shifted);
                // Only a delete on its sheet drops a record op, and only one that places the record on deleted lines:
                // with no later op on the record, the book of the other order has lost it too.
                const recordOps = ops.filter((op) => op.kind === 'record');
                const dropped = recordOps.filter((op) => !shiftOps([op], edit));
                for (const op of dropped) {
                    const where = `seed ${seed} dropped ${JSON.stringify(op)}`;
                    expect(op.set !== undefined && !edit.insert && op.sheet === edit.sheet, where).toBe(true);
                    const last = recordOps.findLast((other) => sameRecord(other, op));
                    if (last === op) expect(holds(first, op), where).toBe(false);
                }
                // With a dropped op goes what it did to a record that stands in either book, and a make of a filter
                // took the place of the sheet's filter, whatever its id.
                const replaced = (op: RecordOp) => op.type === 'filter' && idsBeside(second, op).length > 0;
                if (taken || dropped.some((op) => holds(first, op) || holds(second, op) || replaced(op))) continue;
                for (const op of ops) drawn.count(op.kind === 'record' ? `record ${op.type}` : op.kind);
                drawn.count(edit.insert ? 'insert' : 'delete');
                if (!edit.rows) drawn.count('columns');
                if (dropped.length > 0) drawn.count('record op dropped');
                const said = keys(ops);
                const after = keys(shifted);
                if (after.some((f) => f !== undefined && !said.includes(f))) drawn.count('formula rewritten');
                if (after.length > said.length) drawn.count('filled block cut');
                const of = <K extends Op['kind']>(list: readonly Op[], kind: K, here: boolean) =>
                    list.filter(
                        (op): op is Extract<Op, { kind: K }> =>
                            op.kind === kind && 'sheet' in op && (op.sheet === edit.sheet) === here,
                    );
                // Without the dropped ops the records stand in step, and no input of another sheet is ever dropped.
                const records = shifted.filter((op) => op.kind === 'record');
                for (const [at, op] of recordOps.filter((op) => !dropped.includes(op)).entries()) {
                    if (JSON.stringify(records[at]) === JSON.stringify(op)) continue;
                    moved.add(op.type);
                    drawn.count(`${op.type} moved`);
                }
                const others = of(shifted, 'input', false);
                for (const [at, op] of of(ops, 'input', false).entries()) {
                    if (JSON.stringify(others[at]) !== JSON.stringify(op))
                        drawn.count('input of another sheet changed');
                }
                const ranges = (list: readonly Op[]) =>
                    of(list, 'format', true).reduce((sum, op) => sum + ('ranges' in op ? op.ranges.length : 0), 0);
                if (ranges(shifted) > ranges(ops)) drawn.count('format cut');
                // New lines wear the look of the line they are like: where a format of the entry holds that line,
                // they wear it only when the format came first.
                let inserted = 0;
                const likes = edit.spans.flatMap(([from, to]) => {
                    const pushed = from - inserted;
                    inserted += to - from + 1;
                    if (edit.like === undefined) return [];
                    return [edit.like === 'after' || pushed === 0 ? pushed : pushed - 1];
                });
                const inherits = ops.some(
                    (op) =>
                        op.kind === 'format' &&
                        op.sheet === edit.sheet &&
                        'ranges' in op &&
                        op.ranges.some((rect) =>
                            likes.some((like) => rect[edit.rows ? 0 : 1] <= like && like <= rect[edit.rows ? 2 : 3]),
                        ),
                );
                if (inherits) {
                    const back: LinesOp = { ...edit, insert: false, like: undefined };
                    applyOps(first, [back]);
                    applyOps(second, [back]);
                    drawn.count('equal outside the new lines');
                } else drawn.count('equal');
                expect(bytes(second), `seed ${seed}`).toBe(bytes(first));
            }
        });

        test('the seeds above drew every case', () => {
            const floors = {
                'chart moved': 2,
                columns: 83,
                'comment moved': 3,
                'conditionalFormat moved': 6,
                delete: 151,
                equal: 227,
                'equal outside the new lines': 4,
                'filled block cut': 6,
                'filter moved': 3,
                'filterColumn moved': 13,
                format: 115,
                'format cut': 5,
                'formula rewritten': 43,
                input: 327,
                'input of another sheet changed': 11,
                insert: 80,
                'merge moved': 4,
                'record chart': 22,
                'record comment': 21,
                'record conditionalFormat': 20,
                'record filter': 15,
                'record filterColumn': 69,
                'record image': 23,
                'record merge': 15,
                'record op dropped': 2,
                'record sheet': 142,
                'record validation': 22,
                'sheet moved': 9,
                'validation moved': 4,
            };
            expect(drawn.short(floors)).toEqual([]);
            expect([...moved].sort()).toEqual([
                'chart',
                'comment',
                'conditionalFormat',
                'filter',
                'filterColumn',
                'merge',
                'sheet',
                'validation',
            ]);
        });
    });
});
