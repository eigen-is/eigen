import { describe, expect, test } from 'bun:test';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { LinesOp, Op } from '@workspace/lib/sheets/ops';
import { loadBook } from '../../../engine/book/load-book';
import type { MovedLines } from '../../../engine/book/log';
import { Log } from '../../../engine/book/log';
import type { Context } from '../../../state/context';
import { followLines } from '../../../state/modules/follow-lines';
import type { Selection, SingleRange } from '../../../state/types';
import { reader, workbookOf } from '../../book';
import { below, linesOp, randomOf } from '../../engine/book/book-fixtures';
import { DrawnCases, seedChunks } from '../../seeds';
import { blankView } from '../session/frames';

// The Context on sheet S after a message moved these lines.
function afterLines(set: Partial<Context>, lines: MovedLines, asked: Op[] = []): Context {
    const ctx: Context = { ...blankView(), currentSheetId: 'S', ...set };
    followLines(ctx, lines, asked);
    return ctx;
}
const after = (set: Partial<Context>, ...landed: LinesOp[]) => afterLines(set, { takenBack: [], landed, own: false });
// The same after an own edit the person asked for, or after a press, whose lines the worker made.
const afterAsked = (set: Partial<Context>, ...landed: LinesOp[]) =>
    afterLines(set, { takenBack: [], landed, own: true }, landed);
const afterPress = (set: Partial<Context>, ...landed: LinesOp[]) =>
    afterLines(set, { takenBack: [], landed, own: true });

const rowAbove = linesOp(true, true, 0, 1);
const selected = (row: number[], column: number[], more: Partial<Selection> = {}): Selection => ({
    row,
    column,
    row_focus: row[0],
    column_focus: column[0],
    ...more,
});

describe('the selection', () => {
    test.each<[string, LinesOp, Selection, Selection]>([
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

    test('drops a range that ends up on the cells of a later one, so the grid draws each box once', () => {
        const lines = linesOp(true, false, 2, 1);
        const active = { ...selected([2, 3], [1, 1]), row_focus: 3 };
        const others = [selected([3, 3], [1, 1]), selected([8, 8], [1, 1])];
        expect(after({ selections: [...others, active] }, lines).selections).toEqual([
            selected([7, 7], [1, 1]),
            selected([2, 2], [1, 1]),
        ]);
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

    test('of a new line stays on it through a replay, and a longer one that starts there leaves it out', () => {
        const own = linesOp(true, true, 5, 1);
        // As the worker's post brings it, where the insert that lands again is still one object.
        const replay: MovedLines = structuredClone({ takenBack: [own], landed: [rowAbove, own], own: false });
        const rows = (...row: number[]) =>
            afterLines({ selections: [selected(row, [0, 0])] }, replay).selections?.[0].row;
        // The line an own insert made stands on the row that insert names; the ones beside it moved with the peer's.
        expect(rows(5, 5)).toEqual([5, 5]);
        expect(rows(5, 6)).toEqual([7, 7]);
        expect(rows(3, 5)).toEqual([4, 6]);
    });
});

describe("the tab's own line edits", () => {
    const rowGone = linesOp(true, false, 0, 1);
    const held = { selections: [selected([3, 3], [1, 1])] };
    const open = { ...held, editingCellPosition: [3, 1] };
    const record = { scrollLeft: 0, scrollTop: 0, ...held };

    const rowHere = linesOp(true, true, 3, 1);

    test('leave the selection and a cell opened on it on the new line of an insert the person asked for', () => {
        const ctx = afterAsked(open, rowHere);
        expect([ctx.editingCellPosition, ctx.editingCellGone, ctx.selections]).toEqual([
            [3, 1],
            undefined,
            held.selections,
        ]);
        const column = afterAsked(open, linesOp(false, true, 1, 1));
        expect([column.editingCellPosition, column.selections]).toEqual([[3, 1], held.selections]);
    });

    test("hold both there under a peer's lines that land while the insert waits, and no longer", () => {
        const peers: MovedLines = { takenBack: [], landed: [rowAbove], own: false };
        const waiting = afterLines(open, peers, [rowHere]);
        expect([waiting.editingCellPosition, waiting.selections]).toEqual([[3, 1], held.selections]);
        const answered = afterLines(open, peers);
        expect([answered.editingCellPosition, answered.selections]).toEqual([[4, 1], [selected([4, 4], [1, 1])]]);
    });

    test("follow a peer's column while an own row waits, as the insert names only its row", () => {
        const peers: MovedLines = { takenBack: [], landed: [linesOp(false, true, 0, 1)], own: false };
        const waiting = afterLines(open, peers, [rowHere]);
        expect([waiting.editingCellPosition, waiting.selections]).toEqual([[3, 2], [selected([3, 3], [2, 2])]]);
        expect(afterLines(held, peers, [rowHere]).selections).toEqual([selected([3, 3], [2, 2])]);
    });

    test('leave the selection on a line a press gives back, and move a cell open there off its text', () => {
        expect(afterPress(held, rowHere).selections).toEqual(held.selections);
        const moved = afterPress(open, rowHere);
        expect([moved.editingCellPosition, moved.selections]).toEqual([[4, 1], [selected([4, 4], [1, 1])]]);
    });

    test('move a cell chosen or opened anywhere else, and say when its row is gone', () => {
        expect(afterAsked(held, rowAbove).selections).toEqual([selected([4, 4], [1, 1])]);
        expect(afterAsked(held, rowGone).selections).toEqual([selected([2, 2], [1, 1])]);
        const moved = afterAsked(open, rowGone);
        expect([moved.editingCellPosition, moved.selections]).toEqual([[2, 1], [selected([2, 2], [1, 1])]]);
        const gone = afterAsked(open, linesOp(true, false, 3, 1));
        expect([gone.editingCellPosition, gone.editingCellGone, gone.selections]).toEqual([
            [3, 1],
            true,
            held.selections,
        ]);
    });

    test('leave the selection another sheet opens with again, which they were sent from', () => {
        const ctx = afterAsked({ sheetViewRecord: { T: record } }, { ...rowAbove, sheet: 'T' });
        expect(ctx.sheetViewRecord['T']).toBe(record);
    });
});

test('lines of the sheet on screen end a drag, an open list and the link card, and those of another none', () => {
    const position = { left: 0, top: 0, right: 0, bottom: 0 };
    const origin = { originText: '', originType: 'webpage' as const, originAddress: '' };
    const held = {
        cellSelectMoving: true,
        cellSelectExtending: true,
        rowsResizing: true,
        colsResizing: true,
        validationListOpen: true,
        linkCard: { sheetId: 'S', r: 0, c: 0, ...origin, position, isEditing: false },
    };
    const keys = Object.keys(held);
    const left = (ctx: Context) => keys.filter((key) => Reflect.get(ctx, key));
    expect(left(after(held, rowAbove))).toEqual([]);
    expect(left(after(held, { ...rowAbove, sheet: 'T' }))).toEqual(keys);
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

    const grown = { row: [3, 5], column: [1, 2] };
    test.each([
        ['above it', rowAbove, moved],
        ['inside it', linesOp(true, true, 4, 1), grown],
        ['below it', linesOp(true, true, 5, 1), range],
    ] as const)('move with their cells, the dashed frame too, whoever inserts a row %s', (_, op, to) => {
        for (const ctx of [after(copied('S', range), op), afterAsked(copied('S', range), op)]) {
            expect(ranges(ctx)).toEqual([[to], to, [to]]);
        }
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
        const lower = { row: [8, 8], column: [1, 2] };
        const left = { row: [4, 4], column: [1, 2] };
        expect(ranges(after(copied('S', range, lower), gone))).toEqual([[left], undefined, [left]]);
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
});

describe('the law of a followed cell', () => {
    const drawn = new DrawnCases();
    const cells = Object.fromEntries(Array.from({ length: 8 }, (_, row) => [`A${row + 1}`, `s${row}`]));
    const snapshot = encodeBook(workbookOf({ id: 'S', cells }).content());

    test.each(seedChunks(100, 25))('a copied cell goes where the book puts its text, seeds %i to %i', (first, last) => {
        for (let run = first; run <= last; run += 1) {
            const random = randomOf(run);
            const book = loadBook(snapshot, []);
            if (typeof book === 'string') throw new Error(book);
            const log = new Log(book, 0);
            const rows = () => {
                const sheet = reader(book).sheet('S');
                return new Map(Array.from({ length: 60 }, (_, row) => [sheet?.value(row, 0), row]));
            };
            // A replay can land a row a press gave back beside the one it was, so its text names no one row.
            const givenBack = new Set<unknown>();
            let length = 0;
            for (let turn = 0; turn < 20; turn += 1) {
                const before = rows();
                const now = 45_000 + turn;
                const kind = random();
                const own = kind < 0.35;
                let path = own ? 'own' : 'on top';
                let lines: MovedLines | undefined;
                if (kind < 0.55 && !own) {
                    const pressed = log.press(random() < 0.4, now, turn);
                    lines = pressed.lines;
                    if (pressed.made !== undefined) length += 1;
                    for (const text of rows().keys()) if (!before.has(text)) givenBack.add(text);
                    path = 'pressed';
                } else {
                    // A new row holds a text of its own, which its batch types, so every row can be told from the others.
                    const at = below(random, 9);
                    const typed: Op = { kind: 'input', sheet: 'S', cells: [[at, 0, { v: `n${turn}` }]] };
                    const insert = random() < 0.6;
                    const ops = insert ? [linesOp(true, true, at, 1), typed] : [linesOp(true, false, at, 1)];
                    const from = own || random() < 0.3 ? length : below(random, length + 1);
                    if (from < length) path = 'replayed';
                    lines = log.take(from, [JSON.stringify({ g: 0, now, seed: turn, ops })], own)?.lines;
                    // The worker's post crosses to the grid as a copy.
                    lines = lines && structuredClone(lines);
                    length += 1;
                }
                if (!lines) continue;
                const moved = rows();
                for (const [text, row] of before) {
                    if (typeof text !== 'string' || givenBack.has(text)) continue;
                    const copyRange = [{ row: [row, row], column: [0, 0] }];
                    const copyState = { id: 'x', text, cut: false, dataSheetId: 'S', copyRange };
                    const ctx = afterLines({ copyState, editingCellPosition: [row, 0] }, lines);
                    const to = moved.get(text);
                    expect([text, ctx.copyState?.copyRange[0].row[0]]).toEqual([text, to]);
                    const open = [to ?? row, to === undefined ? true : undefined];
                    expect([text, ctx.editingCellPosition[0], ctx.editingCellGone]).toEqual([text, ...open]);
                    const which = path === 'replayed' && text.startsWith('n') ? 'new line replayed' : path;
                    drawn.count(`${which} ${to === undefined ? 'gone' : 'there'}`);
                }
            }
        }
    });

    test('the seeds above drew every case', () => {
        const floors = {
            'on top gone': 67,
            'on top there': 1730,
            'own gone': 125,
            'own there': 3270,
            'pressed gone': 28,
            'pressed there': 495,
            'replayed gone': 140,
            'replayed there': 1300,
            'new line replayed gone': 46,
            'new line replayed there': 1040,
        };

        expect(drawn.short(floors)).toEqual([]);
    });
});
