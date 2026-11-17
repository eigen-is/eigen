// The selection's reads of the book: select all spans the view's grid, the status bar sums what the book holds, the
// keyboard's range grows over the book's merges, and a move scrolls past the book's frozen panes.

import { describe, expect, test } from 'bun:test';
import type { Context } from '../../../state/context';
import { mergeMoveMain } from '../../../state/modules/cell';
import { calcSelectionInfo, moveHighlightCell, moveHighlightRange, selectAll } from '../../../state/modules/selection';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

const select = (ctx: Context, row: number[], column: number[]) => {
    ctx.selections = [{ row, column, row_focus: row[0], column_focus: column[0] }];
};

// mergeBorder still reads the old matrix, which marks every cell of a merge as the old writers do.
function withOldMerge(ctx: Context, [top, left, bottom, right]: number[]) {
    const data = ctx.sheets[0].data ?? [];
    for (let r = top; r <= bottom; r += 1) {
        for (let c = left; c <= right; c += 1) {
            const span = { rs: bottom - top + 1, cs: right - left + 1 };
            data[r][c] = { mc: r === top && c === left ? { r: top, c: left, ...span } : { r: top, c: left } };
        }
    }
    return ctx;
}

describe('the selection reads the book', () => {
    test('select all spans the grid the view lays out', () => {
        const ctx = bookContext(workbookOf({}), { rows: 7, columns: 3 });
        selectAll(ctx);
        expect([ctx.selections?.[0].row, ctx.selections?.[0].column]).toEqual([
            [0, 6],
            [0, 2],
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

    test('Shift+Down onto a merge takes the whole merge, and on past it', () => {
        const ctx = withOldMerge(bookContext(workbookOf({ merges: ['A2:B3'] })), [1, 0, 2, 1]);
        select(ctx, [0, 0], [0, 0]);
        moveHighlightRange(ctx, 'down', 1, 'rangeOfSelect');
        expect([ctx.selections?.[0].row, ctx.selections?.[0].column]).toEqual([
            [0, 2],
            [0, 1],
        ]);
        moveHighlightRange(ctx, 'down', 1, 'rangeOfSelect');
        expect(ctx.selections?.[0].row).toEqual([0, 3]);
    });

    test('Shift+Up from below a merge runs over it whole, and Shift+Right takes a merge across', () => {
        const ctx = withOldMerge(bookContext(workbookOf({ merges: ['A2:A3'] })), [1, 0, 2, 0]);
        ctx.selections = [{ row: [3, 3], column: [0, 0], row_focus: 3, column_focus: 0 }];
        moveHighlightRange(ctx, 'down', -1, 'rangeOfSelect');
        expect(ctx.selections?.[0].row).toEqual([1, 3]);

        const across = withOldMerge(bookContext(workbookOf({ merges: ['B1:C2'] })), [0, 1, 1, 2]);
        select(across, [0, 0], [0, 0]);
        moveHighlightRange(across, 'right', 1, 'rangeOfSelect');
        expect([across.selections?.[0].row, across.selections?.[0].column]).toEqual([
            [0, 1],
            [0, 2],
        ]);
    });

    test('Shift+Up runs to the highest first row of the merges a row meets, and Shift+Right to the last column', () => {
        const ctx = withOldMerge(
            withOldMerge(bookContext(workbookOf({ merges: ['A2:A3', 'B1:B3'] })), [1, 0, 2, 0]),
            [0, 1, 2, 1],
        );
        ctx.selections = [{ row: [2, 3], column: [0, 1], row_focus: 3, column_focus: 0 }];
        moveHighlightRange(ctx, 'down', -1, 'rangeOfSelect');
        expect(ctx.selections?.[0].row).toEqual([0, 3]);

        const wide = withOldMerge(bookContext(workbookOf({ merges: ['I1:J1'] }), { rows: 5 }), [0, 8, 0, 9]);
        select(wide, [0, 0], [7, 7]);
        moveHighlightRange(wide, 'right', 1, 'rangeOfSelect');
        expect(wide.selections?.[0].column).toEqual([7, 9]);
        // From the merge's last column, Shift+Left grows the range over the column before it.
        wide.selections = [{ row: [0, 0], column: [8, 9], row_focus: 0, column_focus: 9 }];
        moveHighlightRange(wide, 'right', -1, 'rangeOfSelect');
        expect(wide.selections?.[0].column).toEqual([7, 9]);
    });

    // The focus is on the lower merge, so the range grows from the top of the merges its far row meets.
    test('Shift+Down with the focus on a merge below another grows from the top of the higher merge', () => {
        const ctx = withOldMerge(
            withOldMerge(bookContext(workbookOf({ merges: ['A1:A3', 'B3:B4'] })), [0, 0, 2, 0]),
            [2, 1, 3, 1],
        );
        ctx.selections = [{ row: [0, 3], column: [0, 1], row_focus: 2, column_focus: 1 }];
        moveHighlightRange(ctx, 'down', 1, 'rangeOfSelect');
        expect(ctx.selections?.[0].row).toEqual([0, 4]);
    }, 2000);

    test('a selection grows over every merge it meets, and over those they reach', () => {
        const ctx = withOldMerge(
            withOldMerge(bookContext(workbookOf({ merges: ['B2:C3', 'C4:D5'] })), [1, 1, 2, 2]),
            [3, 2, 4, 3],
        );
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
        const ctx = bookContext(workbookOf({ fields: { frozenRows: 2 } }), { rows: 40 });
        ctx.cellmainHeight = 200;
        ctx.cellmainWidth = 500;
        ctx.scrollTop = 200;
        select(ctx, [12, 12], [0, 0]);
        moveHighlightCell(ctx, 'down', -1, 'rangeOfSelect');
        // Row 11 starts at 220, under the 40 px band, so the view scrolls to show it below the band.
        expect(ctx.scrollRequest).toEqual({ top: 180 });
        // The first row below the band scrolls the same way.
        ctx.scrollTop = 40;
        select(ctx, [3, 3], [0, 0]);
        moveHighlightCell(ctx, 'down', -1, 'rangeOfSelect');
        expect(ctx.scrollRequest).toEqual({ top: 0 });
    });
});
