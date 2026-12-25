import { describe, expect, test } from 'bun:test';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Op } from '@workspace/lib/sheets/ops';
import { loadBook } from '../../../engine/book/load-book';
import type { LineStep } from '../../../engine/book/log';
import { Log } from '../../../engine/book/log';
import type { Context } from '../../../state/context';
import { followLines } from '../../../state/modules/follow-lines';
import type { Selection, SingleRange } from '../../../state/types';
import { reader, workbookOf } from '../../book';
import { below, linesOp, randomOf } from '../../engine/book/book-fixtures';
import { DrawnCases, seedChunks } from '../../seeds';
import { blankView } from '../session/frames';

// The Context on sheet S after peers' line edits of that sheet moved its lines.
function after(set: Partial<Context>, ...lines: (Op | LineStep)[]): Context {
    const ctx: Context = { ...blankView(), currentSheetId: 'S', ...set };
    followLines(
        ctx,
        lines.flatMap((line) => ('op' in line ? [line] : line.kind === 'lines' ? [{ op: line }] : [])),
    );
    return ctx;
}

const rowAbove = linesOp(true, true, 0, 1);
const selected = (row: number[], column: number[], more: Partial<Selection> = {}): Selection => ({
    row,
    column,
    row_focus: row[0],
    column_focus: column[0],
    ...more,
});

describe('the selection', () => {
    test.each<[string, Op, Selection, Selection]>([
        ['moves with a row above it', rowAbove, selected([3, 4], [1, 2]), selected([4, 5], [1, 2])],
        [
            'moves with a column before it',
            linesOp(false, false, 0, 1),
            selected([3, 4], [1, 2]),
            selected([3, 4], [0, 1]),
        ],
        ['grows with a row inside it', linesOp(true, true, 4, 1), selected([3, 4], [1, 2]), selected([3, 5], [1, 2])],
        [
            'keeps what is left of it, with the focus inside',
            linesOp(true, false, 2, 2),
            selected([3, 5], [1, 1]),
            { ...selected([2, 3], [1, 1]), row_focus: 3 },
        ],
        [
            'stays where all of it is deleted',
            linesOp(true, false, 2, 5),
            selected([3, 4], [1, 2]),
            selected([3, 4], [1, 2]),
        ],
        [
            'of whole columns keeps its first row under a row above it, and its last value',
            rowAbove,
            selected([0, 99], [1, 2], { column_select: true }),
            { ...selected([0, 100], [1, 2], { column_select: true }), row_focus: 1 },
        ],
        [
            'of whole columns stays whole under a row deleted',
            linesOp(true, false, 5, 2),
            selected([0, 99], [1, 2], { column_select: true }),
            selected([0, 99], [1, 2], { column_select: true }),
        ],
        [
            'of whole columns moves with a column before it',
            linesOp(false, true, 0, 1),
            selected([0, 99], [1, 2], { column_select: true }),
            selected([0, 99], [2, 3], { column_select: true }),
        ],
        [
            'of whole rows keeps its columns under a column',
            linesOp(false, false, 0, 1),
            selected([3, 3], [0, 25], { row_select: true }),
            selected([3, 3], [0, 25], { row_select: true }),
        ],
    ])('%s', (_, op, held, moved) => {
        expect(after({ selections: [held] }, op).selections).toEqual([moved]);
    });

    test('loses a range whose cells are all deleted while another is left', () => {
        const selections = [selected([2, 2], [1, 1]), selected([3, 3], [1, 1])];
        expect(after({ selections }, linesOp(true, false, 2, 1)).selections).toEqual([selected([2, 2], [1, 1])]);
    });

    test('is the object it was where nothing moved, and so are the lists of the other addresses', () => {
        const ctx: Context = {
            ...blankView(),
            currentSheetId: 'S',
            editingCellPosition: [3, 1],
            selections: [selected([3, 3], [1, 1])],
            sheetViewRecord: { T: { scrollLeft: 0, scrollTop: 0, selections: [selected([3, 3], [1, 1])] } },
        };
        const before = { ...ctx };
        followLines(ctx, [{ op: linesOp(true, true, 4, 1) }, { op: { ...rowAbove, sheet: 'U' } }]);
        expect(ctx).toEqual(before);
        for (const key of ['editingCellPosition', 'selections', 'sheetViewRecord'] as const) {
            expect(ctx[key]).toBe(before[key]);
        }
    });

    test('a sheet has open again follows the lines of that sheet, and the open cell does not', () => {
        const record = { scrollLeft: 0, scrollTop: 0, selections: [selected([3, 3], [1, 1])] };
        const ctx = after(
            { editingCellPosition: [3, 1], selections: [selected([3, 3], [1, 1])], sheetViewRecord: { T: record } },
            { ...rowAbove, sheet: 'T' },
        );
        expect(ctx.sheetViewRecord['T'].selections).toEqual([selected([4, 4], [1, 1])]);
        expect(ctx.editingCellPosition).toEqual([3, 1]);
        expect(ctx.selections).toEqual([selected([3, 3], [1, 1])]);
    });

    test('stays while a field picks a range, and goes with a cell that is open then', () => {
        const picking = { pickingRange: true, selections: [selected([3, 3], [1, 1])] };
        expect(after(picking, rowAbove).selections).toBe(picking.selections);
        const open = after({ ...picking, editingCellPosition: [3, 1] }, rowAbove);
        expect([open.editingCellPosition, open.selections]).toEqual([[4, 1], [selected([4, 4], [1, 1])]]);
    });

    test('keeps a new line it starts on through a replay', () => {
        const own = linesOp(true, true, 5, 1);
        const replay = [{ op: { ...own, insert: false }, again: 2 }, { op: rowAbove }, { op: own }];
        // The line an own insert made stands on the row that insert names; the one below it moved with the peer's.
        expect(after({ selections: [selected([5, 5], [0, 0])] }, ...replay).selections?.[0].row).toEqual([5, 5]);
        expect(after({ selections: [selected([5, 6], [0, 0])] }, ...replay).selections?.[0].row).toEqual([5, 7]);
        // A row that a peer puts between the two ends' places makes them cross, so only what is left stays selected.
        const crossed = [{ op: { ...own, insert: false }, again: 2 }, { op: linesOp(true, true, 3, 1) }, { op: own }];
        expect(after({ selections: [selected([4, 5], [0, 0])] }, ...crossed).selections?.[0].row).toEqual([6, 6]);
    });
});

test('a drag of cells or of a line edge goes on from the line it took', () => {
    const drag = { cellSelectMoving: true, cellSelectMoveIndex: [4, 1], selections: [selected([3, 5], [1, 1])] };
    expect(after(drag, rowAbove).cellSelectMoveIndex).toEqual([5, 1]);
    // The grabbed row is deleted, so the drag holds the nearest one left.
    expect(after(drag, linesOp(true, false, 4, 2)).cellSelectMoveIndex).toEqual([3, 1]);
    expect(after({ rowsResizing: true, rowsResizeStart: [80, 4] }, rowAbove).rowsResizeStart).toEqual([80, 5]);
    const column = linesOp(false, true, 0, 1);
    expect(after({ colsResizing: true, colsResizeStart: [80, 4] }, column).colsResizeStart).toEqual([80, 5]);
});

describe('a copied range and the format painter', () => {
    const range = { row: [3, 4], column: [1, 2] };
    const moved = { row: [4, 5], column: [1, 2] };
    const copied = (sheet: string, ...copyRange: SingleRange[]) => ({
        copyState: { id: 'x', text: '', cut: false, dataSheetId: sheet, copyRange },
        painterSource: { sheetId: sheet, range },
        formulaRangeSelections: copyRange,
    });
    const ranges = ({ copyState, painterSource, formulaRangeSelections }: Context) => [
        copyState?.copyRange,
        painterSource?.range,
        formulaRangeSelections,
    ];

    test('move with their cells, the dashed frame too', () => {
        expect(ranges(after(copied('S', range), rowAbove))).toEqual([[moved], moved, [moved]]);
    });

    test('of another sheet follow the lines of that sheet, and the frame those of the sheet on screen', () => {
        expect(ranges(after(copied('T', range), rowAbove))).toEqual([[range], range, [moved]]);
        expect(ranges(after(copied('T', range), { ...rowAbove, sheet: 'T' }))).toEqual([[moved], moved, [range]]);
    });

    test('end when all their cells are deleted, and a copy keeps the ranges that are left', () => {
        const gone = linesOp(true, false, 2, 4);
        const ended = after(copied('S', range), gone);
        expect([ended.copyState, ended.painterSource, ended.formulaRangeSelections]).toEqual([
            undefined,
            undefined,
            [],
        ]);
        const below = { row: [8, 8], column: [1, 2] };
        const left = { row: [4, 4], column: [1, 2] };
        expect(ranges(after(copied('S', range, below), gone))).toEqual([[left], undefined, [left]]);
    });

    test('of whole columns or rows stay whole when their other lines move', () => {
        const columns = { row: [0, 99], column: [1, 2], column_select: true };
        const rows = { row: [3, 4], column: [0, 25], row_select: true };
        const right = { ...columns, row: [0, 100], column: [2, 3] };
        const down = { ...rows, row: [4, 5], column: [0, 26] };
        const ctx = after(copied('S', columns, rows), rowAbove, linesOp(false, true, 0, 1));
        expect(ctx.copyState?.copyRange).toEqual([right, down]);
        expect(ctx.formulaRangeSelections).toEqual([right, down]);
    });

    test('are the objects they were where nothing moved', () => {
        const held = copied('S', range);
        const ctx = after(held, linesOp(true, true, 5, 1));
        expect(ctx.copyState).toBe(held.copyState);
        expect(ctx.painterSource).toBe(held.painterSource);
        expect(ctx.formulaRangeSelections).toBe(held.formulaRangeSelections);
    });
});

describe('the law of a followed cell', () => {
    const drawn = new DrawnCases();
    const cells = Object.fromEntries(Array.from({ length: 8 }, (_, row) => [`A${row + 1}`, `s${row}`]));
    const snapshot = encodeBook(workbookOf({ id: 'S', cells }).content());

    test.each(seedChunks(100, 25))('the open cell goes where the book puts its text, seeds %i to %i', (first, last) => {
        for (let run = first; run <= last; run += 1) {
            const random = randomOf(run);
            const book = loadBook(snapshot, []);
            if (typeof book === 'string') throw new Error(book);
            const log = new Log(book, 0);
            const rows = () => {
                const sheet = reader(book).sheet('S');
                return new Map(Array.from({ length: 60 }, (_, row) => [sheet?.value(row, 0), row]));
            };
            for (let length = 0; length < 14; length += 1) {
                // A new row holds a text of its own, which its batch types, so every row can be told from the others.
                const at = below(random, 9);
                const typed: Op = { kind: 'input', sheet: 'S', cells: [[at, 0, { v: `n${length}` }]] };
                const insert = random() < 0.6;
                const ops = insert ? [linesOp(true, true, at, 1), typed] : [linesOp(true, false, at, 1)];
                const own = random() < 0.4;
                const from = own || random() < 0.3 ? length : below(random, length + 1);
                const before = rows();
                const batch = { g: 0, now: 45_000 + length, seed: length, ops };
                const lines = log.take(from, [JSON.stringify(batch)], own)?.lines;
                if (own) continue;
                const moved = rows();
                for (const [text, row] of before) {
                    if (typeof text !== 'string') continue;
                    const ctx = after({ editingCellPosition: [row, 0] }, ...(lines ?? []));
                    const to = moved.get(text);
                    expect([text, ctx.editingCellGone]).toEqual([text, to === undefined ? true : undefined]);
                    if (to !== undefined) expect([text, ...ctx.editingCellPosition]).toEqual([text, to, 0]);
                    const path = from === length ? 'on top' : text.startsWith('n') ? 'new line replayed' : 'replayed';
                    drawn.count(`${path} ${to === undefined ? 'gone' : 'there'}`);
                }
            }
        }
    });

    test('the seeds above drew every case', () => {
        const floors = {
            'on top gone': 85,
            'on top there': 1690,
            'replayed gone': 133,
            'replayed there': 1185,
            'new line replayed gone': 37,
            'new line replayed there': 780,
        };

        expect(drawn.short(floors)).toEqual([]);
    });
});
