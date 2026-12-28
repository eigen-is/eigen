import { describe, expect, test } from 'bun:test';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { LinesOp, Op, PlaceOp, ReorderOp, Span } from '@workspace/lib/sheets/ops';
import { loadBook } from '../../../engine/book/load-book';
import type { MovedCells } from '../../../engine/book/log';
import { Log } from '../../../engine/book/log';
import type { Context } from '../../../state/context';
import { followLines, settleSelection } from '../../../state/modules/follow-lines';
import type { Selection, SingleRange } from '../../../state/types';
import { reader, workbookOf } from '../../book';
import { below, linesOp, moveOp, randomOf } from '../../engine/book/book-fixtures';
import { DrawnCases, seedChunks } from '../../seeds';
import { blankView } from '../session/frames';

// The Context on sheet S after a message moved these lines.
function afterLines(set: Partial<Context>, lines: MovedCells, asked: Op[] = []): Context {
    const ctx: Context = { ...blankView(), currentSheetId: 'S', ...set };
    followLines(ctx, lines, asked);
    return ctx;
}
const after = (set: Partial<Context>, ...landed: PlaceOp[]) => afterLines(set, { takenBack: [], landed, own: false });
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
        const replay: MovedCells = structuredClone({ takenBack: [own], landed: [rowAbove, own], own: false });
        const rows = (...row: number[]) =>
            afterLines({ selections: [selected(row, [0, 0])] }, replay).selections?.[0].row;
        // The line an own insert made stands on the row that insert names; the ones beside it moved with the peer's.
        expect(rows(5, 5)).toEqual([5, 5]);
        expect(rows(5, 6)).toEqual([7, 7]);
        expect(rows(3, 5)).toEqual([4, 6]);
    });
});

test('an open cell goes with a sort of columns, and the selection with it', () => {
    const op: ReorderOp = { kind: 'reorder', sheet: 'S', rect: [0, 0, 9, 2], rows: false, order: [1, 2, 0] };
    const ctx = after({ editingCellPosition: [3, 1], selections: [selected([3, 3], [1, 1])] }, op);
    settleSelection(ctx);
    expect([ctx.editingCellPosition, ctx.selections]).toMatchObject([
        [3, 0],
        [{ row: [3, 3], column: [0, 0], row_focus: 3, column_focus: 0 }],
    ]);
});

// B1:B2 of sheet S is a merge.
test.each<[string, Partial<Context>, Partial<Selection>, row: Span]>([
    ['a range takes the merge along', {}, {}, [0, 1]],
    ['a whole row stays the one row', {}, { row_select: true }, [1, 1]],
    ['a range a field picks stays as picked', { pickingRange: true }, {}, [1, 1]],
])('under a merge that came over a part of it, %s', (_, set, whole, row) => {
    const ctx: Context = {
        ...blankView(),
        ...set,
        currentSheetId: 'S',
        book: reader(workbookOf({ id: 'S', name: 'S', merges: ['B1:B2'] })),
        selections: [selected([1, 1], [0, 1], whole)],
    };
    settleSelection(ctx);
    expect(ctx.selections).toMatchObject([{ row, column: [0, 1] }]);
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
        const peers: MovedCells = { takenBack: [], landed: [rowAbove], own: false };
        const waiting = afterLines(open, peers, [rowHere]);
        expect([waiting.editingCellPosition, waiting.selections]).toEqual([[3, 1], held.selections]);
        const answered = afterLines(open, peers);
        expect([answered.editingCellPosition, answered.selections]).toEqual([[4, 1], [selected([4, 4], [1, 1])]]);
    });

    test("follow a peer's column while an own row waits, as the insert names only its row", () => {
        const peers: MovedCells = { takenBack: [], landed: [linesOp(false, true, 0, 1)], own: false };
        const waiting = afterLines(open, peers, [rowHere]);
        expect([waiting.editingCellPosition, waiting.selections]).toEqual([[3, 2], [selected([3, 3], [2, 2])]]);
        expect(afterLines(held, peers, [rowHere]).selections).toEqual([selected([3, 3], [2, 2])]);
    });

    test.each([
        ['target', moveOp([7, 1, 8, 1], 2, 1)],
        ['source', moveOp([2, 1, 3, 1], 7, 1)],
    ])(
        "hold both on the %s of a cut-paste the person asked for, under a peer's row that lands first too",
        (_, paste) => {
            for (const landed of [[paste], [rowAbove], [rowAbove, paste]]) {
                const ctx = afterLines(open, { takenBack: [], landed, own: false }, [paste]);
                expect([ctx.editingCellPosition, ctx.editingCellGone, ctx.selections]).toEqual([
                    [3, 1],
                    undefined,
                    held.selections,
                ]);
            }
            // Without having asked for it the cell goes along, or is gone.
            const theirs = after(open, paste);
            expect(theirs.editingCellGone ?? theirs.editingCellPosition).not.toEqual([3, 1]);
            const elsewhere = { ...paste, sheet: 'T', toSheet: 'T' };
            const other = afterLines(open, { takenBack: [], landed: [rowAbove], own: false }, [elsewhere]);
            expect(other.editingCellPosition).toEqual([4, 1]);
        },
    );

    const sort: ReorderOp = { kind: 'reorder', sheet: 'S', rect: [2, 0, 4, 3], rows: true, order: [1, 2, 0] };
    test.each<[string, LinesOp, PlaceOp, number[]]>([
        ["stays on a new row under a peer's sort of rows", rowHere, sort, [3, 1]],
        ["goes with its row in a new column under a peer's sort of rows", linesOp(false, true, 1, 1), sort, [2, 1]],
        ["stays on a new row under a peer's cut-paste", rowHere, moveOp([3, 1, 3, 1], 8, 2), [3, 1]],
        [
            "stays in a new column under a peer's cut-paste",
            linesOp(false, true, 1, 1),
            moveOp([3, 1, 3, 1], 8, 2),
            [3, 1],
        ],
    ])('a cell %s', (_, asked, theirs, to) => {
        const ctx = afterLines(open, { takenBack: [], landed: [theirs], own: false }, [asked]);
        expect([ctx.editingCellPosition, ctx.editingCellGone]).toEqual([to, undefined]);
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

test('cells that move on the sheet on screen end a drag, an open list and the link card, on another sheet none', () => {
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
    const fromT = { ...moveOp([0, 0, 0, 0], 3, 1), sheet: 'T' };
    expect([left(after(held, fromT)), left(after(held, { ...fromT, toSheet: 'T' }))]).toEqual([[], keys]);
    expect(left(after(held, moveOp([0, 0, 0, 0], 3, 1, 'T')))).toEqual([]);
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
    const cells = Object.fromEntries(
        Array.from({ length: 8 }, (_, row) => [
            [`A${row + 1}`, `a${row}`],
            [`B${row + 1}`, `b${row}`],
        ]).flat(),
    );
    const snapshot = encodeBook(workbookOf({ id: 'S', cells }, { id: 'T' }).content());

    // An edit that moves cells of the first rows, and what else its batch does.
    function drawOps(random: () => number, turn: number): Op[] {
        const at = below(random, 9);
        const kind = random();
        // A new row holds a text of its own, which its batch types, so every row can be told from the others.
        if (kind < 0.4) {
            const typed: Op = { kind: 'input', sheet: 'S', cells: [[at, 0, { v: `n${turn}` }]] };
            return [linesOp(true, true, at, 1), typed];
        }
        if (kind < 0.6) return [linesOp(true, false, at, 1)];
        const column = below(random, 2);
        if (kind < 0.8) {
            const order = Array.from({ length: 5 }, (_, line) => ({ line, by: random() }))
                .sort((a, b) => a.by - b.by)
                .map(({ line }) => line);
            // One column of the two or both, so a cell beside the sorted ones stays.
            return [{ kind: 'reorder', sheet: 'S', rect: [at, column, at + 4, 1], rows: true, order }];
        }
        return [moveOp([at, column, at + 1, column], below(random, 9), below(random, 3), random() < 0.8 ? 'S' : 'T')];
    }

    test.each(seedChunks(200, 25))('a cell goes where the book puts its text, seeds %i to %i', (first, last) => {
        for (let run = first; run <= last; run += 1) {
            const random = randomOf(run);
            const book = loadBook(snapshot, []);
            if (typeof book === 'string') throw new Error(book);
            const log = new Log(book, 0);
            const places = () => {
                const sheet = reader(book).sheet('S');
                return new Map(
                    Array.from({ length: 60 }, (_, row) =>
                        [0, 1, 2].map((column) => [sheet?.value(row, column), [row, column]] as [unknown, number[]]),
                    ).flat(),
                );
            };
            // A replay can land a text a press gave back beside the one it was, so that text names no one cell.
            const givenBack = new Set<unknown>();
            let length = 0;
            for (let turn = 0; turn < 20; turn += 1) {
                const before = places();
                const now = 45_000 + turn;
                const kind = random();
                const own = kind < 0.35;
                let path = own ? 'own' : 'on top';
                let moved: MovedCells | undefined;
                if (kind < 0.55 && !own) {
                    const pressed = log.press(random() < 0.4, now, turn);
                    moved = pressed.moved;
                    if (pressed.made !== undefined) length += 1;
                    for (const text of places().keys()) if (!before.has(text)) givenBack.add(text);
                    path = 'pressed';
                } else {
                    const ops = drawOps(random, turn);
                    const from = own || random() < 0.3 ? length : below(random, length + 1);
                    if (from < length) path = 'replayed';
                    moved = log.take(from, [JSON.stringify({ g: 0, now, seed: turn, ops })], own)?.moved;
                    // The worker's post crosses to the grid as a copy.
                    moved = moved && structuredClone(moved);
                    length += 1;
                }
                if (!moved) continue;
                const ops = [...moved.takenBack, ...moved.landed];
                const byLines = ops.every((op) => op.kind === 'lines');
                const after = places();
                for (const [text, [row, column]] of before) {
                    if (typeof text !== 'string' || givenBack.has(text)) continue;
                    const range = { row: [row, row], column: [column, column] };
                    const copyState = { id: 'x', text, cut: false, dataSheetId: 'S', copyRange: [range] };
                    const ctx = afterLines({ copyState, editingCellPosition: [row, column] }, moved);
                    const to = after.get(text);
                    expect([text, ctx.editingCellPosition, ctx.editingCellGone]).toEqual([
                        text,
                        to ?? [row, column],
                        to ? undefined : true,
                    ]);
                    // A copied range stays under a sort and a cut-paste.
                    if (byLines) expect([text, ctx.copyState?.copyRange[0].row[0]]).toEqual([text, to?.[0]]);
                    const which = path === 'replayed' && text.startsWith('n') ? 'new line replayed' : path;
                    drawn.count(`${which} ${to ? 'there' : 'gone'}`);
                    for (const { kind } of ops) drawn.count(kind);
                }
            }
        }
    });

    test('the seeds above drew every case', () => {
        const floors = {
            'on top gone': 195,
            'on top there': 5450,
            'own gone': 320,
            'own there': 9700,
            'pressed gone': 35,
            'pressed there': 1230,
            'replayed gone': 420,
            'replayed there': 5100,
            'new line replayed gone': 32,
            'new line replayed there': 1250,
            reorder: 18_000,
            move: 16_000,
        };

        expect(drawn.short(floors)).toEqual([]);
    });
});
