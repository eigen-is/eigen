// The selection's reads of the book: select all spans the view's grid, the status bar sums what the book holds, the
// keyboard's range grows over the book's merges, and a move scrolls past the book's frozen panes.

import { describe, expect, spyOn, test } from 'bun:test';
import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import type { Rect } from '@workspace/lib/sheets/ops';
import { countCalls } from '@workspace/lib/test/count-calls';
import { Sheet } from '../../../engine/book/handle';
import type { Context } from '../../../state/context';
import { mergeMoveMain } from '../../../state/modules/cell';
import {
    calcSelectionInfo,
    selectAll,
    selectedRanges,
    selectIsOverlap,
    selectTitlesRange,
} from '../../../state/modules/selection';
import { extendFocusTo, moveHighlightCell, moveHighlightRange } from '../../../state/modules/selection-move';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

const select = (ctx: Context, row: number[], column: number[]) => {
    ctx.selections = [{ row, column, row_focus: row[0], column_focus: column[0] }];
};

describe('the selection reads the book', () => {
    test('select all spans the grid the view lays out', () => {
        const ctx = bookContext(workbookOf({ cells: { AD120: 1 } }));
        selectAll(ctx);
        expect([ctx.selections?.[0].row, ctx.selections?.[0].column]).toEqual([
            [0, 119],
            [0, 29],
        ]);
    });

    test('the status bar counts every shown value and sums the numbers that are not dates', () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: 10, A2: 'x', A3: '=A1*2', A4: 45_000, A5: 1000, A6: 7, A7: true, B1: 5 },
                looks: [['A4', { fa: 'yyyy-mm-dd' }]],
                rows: [[[5, 5], { hidden: 1 }]],
                columns: [[[1, 1], { hidden: 1 }]],
            }),
        );
        select(ctx, [0, 7], [0, 1]);
        expect(calcSelectionInfo(ctx)).toEqual({
            numberC: 3,
            count: 6,
            sum: '1030.00',
            max: '1000.00',
            min: '10.00',
            average: '343.33',
        });
    });

    test('a row a filter leaves out counts as hidden', () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: 1, A2: 2, A3: 4 },
                records: {
                    filter: { f: { rect: [0, 0, 2, 0] } },
                    filterColumn: { fc: { filter: 'f', column: 0, rows: [[1, 1]] } },
                },
            }),
        );
        select(ctx, [0, 2], [0, 0]);
        expect(calcSelectionInfo(ctx).sum).toBe('5.00');
    });

    // Column B or row 2 as a press on its header selects it, on the 100 rows and 26 columns a small sheet shows.
    const pickColumn = (ctx: Context) => {
        ctx.selections = [{ row: [0, 99], column: [1, 1], row_focus: 0, column_focus: 1, column_select: true }];
    };
    const pickRow = (ctx: Context) => {
        ctx.selections = [{ row: [1, 1], column: [0, 25], row_focus: 1, column_focus: 0, row_select: true }];
    };
    const [lastRow, lastColumn] = [GRID_ROWS - 1, GRID_COLUMNS - 1];

    test.each<[string, (ctx: Context) => void, (ctx: Context) => void, Rect]>([
        ['Down from a column', pickColumn, (ctx) => moveHighlightCell(ctx, 'down', 1), [1, 1, 1, 1]],
        ['Right from a column', pickColumn, (ctx) => moveHighlightCell(ctx, 'right', 1), [0, 2, 0, 2]],
        ['Down from a row', pickRow, (ctx) => moveHighlightCell(ctx, 'down', 1), [2, 0, 2, 0]],
        ['Shift+Up from a column', pickColumn, (ctx) => moveHighlightRange(ctx, 'down', -1), [0, 1, 98, 1]],
        ['Shift+Home from a row', pickRow, (ctx) => extendFocusTo(ctx, { column: 0 }), [1, 0, 1, 0]],
        ['Shift+Down from a column', pickColumn, (ctx) => moveHighlightRange(ctx, 'down', 1), [0, 1, lastRow, 1]],
        ['Shift+Right from a column', pickColumn, (ctx) => moveHighlightRange(ctx, 'right', 1), [0, 1, lastRow, 2]],
        ['Shift+Down from a row', pickRow, (ctx) => moveHighlightRange(ctx, 'down', 1), [1, 0, 2, lastColumn]],
    ])('%s is whole only while it spans the grid', (_, pick, move, selected) => {
        const ctx = bookContext(workbookOf({}));
        pick(ctx);
        move(ctx);
        expect(selectedRanges(ctx)).toEqual([selected]);
    });

    // Rows 2 and 3 hidden by hand, row 4 by a filter, and column B hidden.
    const withHidden = (): Context =>
        bookContext(
            workbookOf({
                rows: [[[1, 2], { hidden: 1 }]],
                columns: [[[1, 1], { hidden: 1 }]],
                records: {
                    filter: { f: { rect: [0, 0, 5, 0] } },
                    filterColumn: { fc: { filter: 'f', column: 0, rows: [[3, 3]] } },
                },
            }),
        );

    test.each<[string, number[], 'down' | 'right', number, number[]]>([
        ['down', [0, 0], 'down', 1, [4, 0]],
        ['up', [4, 0], 'down', -1, [0, 0]],
        ['right', [0, 0], 'right', 1, [0, 2]],
        ['left', [0, 2], 'right', -1, [0, 0]],
    ])(
        'a move %s steps over the lines hidden by hand and by a filter',
        (_, [row, column], way, step, [toRow, toColumn]) => {
            const ctx = withHidden();
            select(ctx, [row, row], [column, column]);
            moveHighlightCell(ctx, way, step);
            expect(ctx.selections?.[0]).toMatchObject({ row_focus: toRow, column_focus: toColumn });
        },
    );

    test('a move toward an edge with only hidden lines stays where it is', () => {
        const ctx = bookContext(
            workbookOf({
                rows: [
                    [[0, 1], { hidden: 1 }],
                    [[5, GRID_ROWS - 1], { hidden: 1 }],
                ],
            }),
        );
        select(ctx, [2, 2], [0, 0]);
        moveHighlightCell(ctx, 'down', -1);
        expect(ctx.selections?.[0].row).toEqual([2, 2]);
        select(ctx, [4, 4], [0, 0]);
        moveHighlightCell(ctx, 'down', 1);
        expect(ctx.selections?.[0].row).toEqual([4, 4]);
    });

    test('Down onto a merge selects the whole merge with its first cell the focus, and Down again leaves it', () => {
        const ctx = bookContext(workbookOf({ merges: ['A2:B3'] }));
        select(ctx, [0, 0], [0, 0]);
        moveHighlightCell(ctx, 'down', 1);
        expect(ctx.selections?.[0]).toMatchObject({ row: [1, 2], column: [0, 1], row_focus: 1, column_focus: 0 });
        moveHighlightCell(ctx, 'down', 1);
        expect(ctx.selections?.[0]).toMatchObject({ row: [3, 3], column: [0, 0] });
    });

    test('Shift+Down onto a merge takes the whole merge, and on past it', () => {
        const ctx = bookContext(workbookOf({ merges: ['A2:B3'] }));
        select(ctx, [0, 0], [0, 0]);
        moveHighlightRange(ctx, 'down', 1);
        expect([ctx.selections?.[0].row, ctx.selections?.[0].column]).toEqual([
            [0, 2],
            [0, 1],
        ]);
        moveHighlightRange(ctx, 'down', 1);
        expect(ctx.selections?.[0].row).toEqual([0, 3]);
    });

    test('Shift+Up from below a merge runs over it whole, and Shift+Right takes a merge across', () => {
        const ctx = bookContext(workbookOf({ merges: ['A2:A3'] }));
        ctx.selections = [{ row: [3, 3], column: [0, 0], row_focus: 3, column_focus: 0 }];
        moveHighlightRange(ctx, 'down', -1);
        expect(ctx.selections?.[0].row).toEqual([1, 3]);

        const across = bookContext(workbookOf({ merges: ['B1:C2'] }));
        select(across, [0, 0], [0, 0]);
        moveHighlightRange(across, 'right', 1);
        expect([across.selections?.[0].row, across.selections?.[0].column]).toEqual([
            [0, 1],
            [0, 2],
        ]);
    });

    test('Shift+Up runs to the highest first row of the merges a row meets, and Shift+Right to the last column', () => {
        const ctx = bookContext(workbookOf({ merges: ['A2:A3', 'B1:B3'] }));
        ctx.selections = [{ row: [2, 3], column: [0, 1], row_focus: 3, column_focus: 0 }];
        moveHighlightRange(ctx, 'down', -1);
        expect(ctx.selections?.[0].row).toEqual([0, 3]);

        const wide = bookContext(workbookOf({ merges: ['I1:J1'] }));
        select(wide, [0, 0], [7, 7]);
        moveHighlightRange(wide, 'right', 1);
        expect(wide.selections?.[0].column).toEqual([7, 9]);
        // From the merge's last column, Shift+Left grows the range over the column before it.
        wide.selections = [{ row: [0, 0], column: [8, 9], row_focus: 0, column_focus: 9 }];
        moveHighlightRange(wide, 'right', -1);
        expect(wide.selections?.[0].column).toEqual([7, 9]);
    });

    // The focus is on the lower merge, so the range grows from the top of the merges its far row meets. Each step of the
    // walks from merge to merge asks the sheet for its merges, so one that never ends throws at the maximum.
    test('Shift+Down with the focus on a merge below another grows from the top of the higher merge', async () => {
        const ctx = bookContext(workbookOf({ merges: ['A1:A3', 'B3:B4'] }));
        ctx.selections = [{ row: [0, 3], column: [0, 1], row_focus: 2, column_focus: 1 }];
        const asks = await countCalls(
            100,
            (count) => {
                count(spyOn(Sheet.prototype, 'mergesIn'));
                count(spyOn(Sheet.prototype, 'touchesMerge'));
            },
            () => moveHighlightRange(ctx, 'down', 1),
        );
        expect(ctx.selections?.[0].row).toEqual([0, 4]);
        expect(asks).toBeLessThanOrEqual(100);
    });

    test('Shift+Up from a merged focus stops above the merge at the far row, as Shift+Left does', () => {
        const down = bookContext(workbookOf({ merges: ['A1:A2', 'A5:A6'] }));
        down.selections = [{ row: [0, 5], column: [0, 0], row_focus: 0, column_focus: 0 }];
        moveHighlightRange(down, 'down', -1);
        expect(down.selections?.[0].row).toEqual([0, 3]);

        const across = bookContext(workbookOf({ merges: ['A1:B1', 'E1:F1'] }));
        across.selections = [{ row: [0, 0], column: [0, 5], row_focus: 0, column_focus: 0 }];
        moveHighlightRange(across, 'right', -1);
        expect(across.selections?.[0].column).toEqual([0, 3]);
    });

    test('a range with a merged focus stretches down, as it stretches right', () => {
        const down = bookContext(workbookOf({ merges: ['A1:A2'] }));
        down.selections = [{ row: [0, 3], column: [0, 0], row_focus: 0, column_focus: 0 }];
        moveHighlightRange(down, 'down', 1);
        expect(down.selections?.[0].row).toEqual([0, 4]);

        const across = bookContext(workbookOf({ merges: ['A1:B1'] }));
        across.selections = [{ row: [0, 0], column: [0, 3], row_focus: 0, column_focus: 0 }];
        moveHighlightRange(across, 'right', 1);
        expect(across.selections?.[0].column).toEqual([0, 4]);
        // The range's box follows its lines: five default columns less the grid line.
        expect(across.selections?.[0].width_move).toBe(across.visibledatacolumn[4] - 1);
    });

    // Rows and columns walk alike: a book and its mirror image give mirrored ranges.
    test('Shift and an arrow treat rows as they treat columns', () => {
        const flip = (range: string) =>
            range
                .split(':')
                .map((cell) => `${String.fromCharCode(64 + Number(cell.slice(1)))}${cell.charCodeAt(0) - 64}`)
                .join(':');
        const books = [['A2:B3'], ['B1:B2', 'B4:C5'], ['A1:A2', 'A5:A6', 'B3:C3'], ['C2:D4', 'A3:B3'], []];
        const ranges = [
            { row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 },
            { row: [0, 4], column: [0, 1], row_focus: 0, column_focus: 0 },
            { row: [1, 5], column: [0, 2], row_focus: 5, column_focus: 2 },
            { row: [2, 3], column: [1, 1], row_focus: 2, column_focus: 1 },
            { row: [0, 5], column: [0, 0], row_focus: 3, column_focus: 0 },
        ];
        for (const merges of books) {
            for (const range of ranges) {
                for (const steps of [[1], [-1], [1, 1, -1], [-1, -1, 1, 1, 1]]) {
                    const down = bookContext(workbookOf({ merges }));
                    const right = bookContext(workbookOf({ merges: merges.map(flip) }));
                    down.selections = [structuredClone(range)];
                    right.selections = [
                        {
                            row: [...range.column],
                            column: [...range.row],
                            row_focus: range.column_focus,
                            column_focus: range.row_focus,
                        },
                    ];
                    for (const step of steps) {
                        moveHighlightRange(down, 'down', step);
                        moveHighlightRange(right, 'right', step);
                    }
                    expect([right.selections?.[0].column, right.selections?.[0].row]).toEqual([
                        down.selections?.[0].row,
                        down.selections?.[0].column,
                    ]);
                }
            }
        }
    });

    test('ranges that share a cell overlap, and ranges that only touch do not', () => {
        const ctx = bookContext(workbookOf({}));
        const at = (row: number[], column: number[]) => ({ row, column });
        ctx.selections = [at([0, 2], [0, 2]), at([3, 4], [0, 2]), at([0, 2], [3, 3])];
        expect(selectIsOverlap(ctx)).toBe(false);
        ctx.selections.push(at([2, 3], [3, 5]));
        expect(selectIsOverlap(ctx)).toBe(true);
        ctx.selections = [at([0, 9], [1, 1]), at([4, 4], [0, 5])];
        expect(selectIsOverlap(ctx)).toBe(true);
        ctx.selections = [at([2, 2], [0, 0]), at([0, 2], [0, 0])];
        expect(selectIsOverlap(ctx)).toBe(true);
    });

    test('the selected lines of a header come as runs of adjoining lines', () => {
        expect(selectTitlesRange(new Set([4, 5, 6, 1, 2, 9]))).toEqual([[1, 2], [4, 5, 6], [9]]);
        expect(selectTitlesRange(new Set())).toEqual([]);
    });

    test('a selection grows over every merge it meets, and over those they reach', () => {
        const ctx = bookContext(workbookOf({ merges: ['B2:C3', 'C4:D5'] }));
        const grown = mergeMoveMain(ctx, [1, 1], [2, 3], 0, 0, 0, 0);
        expect(grown?.slice(0, 2)).toEqual([
            [1, 3],
            [1, 4],
        ]);
        expect(mergeMoveMain(ctx, [6, 6], [6, 6], 0, 0, 0, 0)?.slice(0, 2)).toEqual([
            [6, 6],
            [6, 6],
        ]);
    });

    test('a move under frozen rows scrolls up past the frozen band', () => {
        const ctx = bookContext(workbookOf({ fields: { frozenRows: 2 } }));
        ctx.cellmainHeight = 200;
        ctx.cellmainWidth = 500;
        ctx.scrollTop = 200;
        select(ctx, [12, 12], [0, 0]);
        moveHighlightCell(ctx, 'down', -1);
        // Row 11 starts at 220, under the 40 px band, so the view scrolls to show it below the band.
        expect(ctx.scrollRequest).toEqual({ top: 180 });
        // The first row below the band scrolls the same way.
        ctx.scrollTop = 40;
        select(ctx, [3, 3], [0, 0]);
        moveHighlightCell(ctx, 'down', -1);
        expect(ctx.scrollRequest).toEqual({ top: 0 });
    });
});
