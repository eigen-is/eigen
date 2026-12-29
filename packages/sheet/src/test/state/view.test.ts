// settleView, which runs for every version of the book with what that version changed. A load lays the first shown
// sheet out from the lines the book holds; a version that names its changed cells drops the rule counts and chart
// drawings that read them and keeps every other, so a top-N rule over a column counts once, not once a keystroke.

import { describe, expect, spyOn, test } from 'bun:test';
import { GRID_ROWS } from '@workspace/formula/text';
import { DEFAULT_CHART_SERIES_STYLE, newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import type { DataValidationRule } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, DefaultRuleRecord, Op, Rect } from '@workspace/lib/sheets/ops';
import { applyOps } from '../../engine/book/apply-ops';
import { cellsOf } from '../../engine/book/handle';
import type { Workbook } from '../../engine/book/workbook';
import * as chartData from '../../engine/chart-data';
import type { Context } from '../../state/context';
import { sheetChartSvg } from '../../state/modules/chart';
import { conditionalStyles } from '../../state/modules/condition-format';
import { freezeOf, getFrozenHandleLeft, getFrozenHandleTop } from '../../state/modules/freeze';
import { extendWholeLines } from '../../state/modules/selection';
import { moveHighlightCell, moveHighlightRange } from '../../state/modules/selection-move';
import type { Axis } from '../../state/types';
import type { Changed } from '../../state/view';
import { bothChanged, changeSheet, firstVisibleSheetId, reachView, settleView } from '../../state/view';
import type { SheetSpec } from '../book';
import { workbookOf } from '../book';
import { byCell } from '../cell-styles';
import { bookContext } from './factories/book-context';
import { listRule, tickBox } from './factories/validations';

const stylesIn = (...args: Parameters<typeof conditionalStyles>) => byCell(conditionalStyles(...args));

// A rule that styles the largest value of its ranges, unless `part` says another.
const rule = (ranges: Rect[], part: Partial<DefaultRuleRecord> = {}): ConditionalFormatRecord => ({
    type: 'default',
    order: 'a0',
    look: { bg: '#ff0000' },
    conditionName: 'top10',
    conditionValue: ['1'],
    ranges,
    ...part,
});

// A second version of the book, made by hand: the ops land, the values settle, and the view is told what changed.
function version(ctx: Context, workbook: Workbook, ops: Op[], changed: Changed) {
    applyOps(workbook, ops);
    workbook.engine.recalc();
    ctx.book = cellsOf(workbook, workbook.engine);
    settleView(ctx, changed, changed === 'all');
}

const typed = (row: number, column: number, v: number, sheet = 's1'): Op => ({
    kind: 'input',
    sheet,
    cells: [[row, column, { v }]],
});
const styled = (ctx: Context) => Object.keys(stylesIn(ctx, [[0, 0, 20, 5]])).sort();

describe('the layout of a load', () => {
    const laidOut = (spec: SheetSpec) => bookContext(workbookOf(spec));

    test('a layout that comes out the same keeps its arrays, and one that does not brings new ones', () => {
        const workbook = workbookOf({ rows: [[[3, 3], { size: 40 }]] });
        const ctx = bookContext(workbook);
        extendWholeLines(ctx, 'column', 1);
        const { visibledatarow, visibledatacolumn, selections } = ctx;
        settleView(ctx, [['s1', [0, 0, 0, 0]]], true);
        expect(ctx.selections).toBe(selections);
        expect(ctx.visibledatarow).toBe(visibledatarow);
        expect(ctx.visibledatacolumn).toBe(visibledatacolumn);
        version(
            ctx,
            workbook,
            [{ kind: 'format', sheet: 's1', lines: 'rows', spans: [[4, 4]], set: { size: 50 } }],
            'all',
        );
        expect(ctx.visibledatarow).not.toBe(visibledatarow);
        expect(ctx.visibledatacolumn).toBe(visibledatacolumn);
    });

    test('a sheet shows the default grid, each line its default size', () => {
        const ctx = laidOut({});
        expect(ctx.visibledatarow).toHaveLength(100);
        expect(ctx.visibledatacolumn).toHaveLength(26);
        expect(ctx.visibledatarow.slice(0, 3)).toEqual([
            ctx.defaultrowlen,
            2 * ctx.defaultrowlen,
            3 * ctx.defaultrowlen,
        ]);
        expect(ctx.rh_height).toBe(100 * ctx.defaultrowlen + 80);
        expect(ctx.ch_width).toBe(26 * ctx.defaultcollen + 120);
        expect(ctx.showGridLines).toBe(true);
    });

    test("a line takes its stored size, a hidden one none, and the sheet's own defaults fill the rest", () => {
        const ctx = laidOut({
            fields: { defaultRowHeight: 30, defaultColWidth: 50, grid: 0 },
            rows: [
                [[1, 2], { size: 10 }],
                [[4, 4], { hidden: 1, size: 99 }],
            ],
            columns: [[[0, 0], { size: 7 }]],
        });
        expect(ctx.visibledatarow.slice(0, 6)).toEqual([30, 40, 50, 80, 80, 110]);
        expect(ctx.visibledatacolumn.slice(0, 2)).toEqual([7, 57]);
        expect(ctx.showGridLines).toBe(false);
    });

    test('a row the filter leaves out takes no room', () => {
        const ctx = laidOut({
            records: {
                filter: { f: { rect: [0, 0, 5, 1] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[2, 3]] } },
            },
        });
        const size = ctx.defaultrowlen;
        expect(ctx.visibledatarow.slice(0, 5)).toEqual([size, 2 * size, 2 * size, 2 * size, 3 * size]);
    });

    test('the grid reaches the last used cell and the last merge', () => {
        expect(laidOut({ cells: { AD150: 1 } }).visibledatarow).toHaveLength(150);
        expect(laidOut({ cells: { AD150: 1 } }).visibledatacolumn).toHaveLength(30);
        expect(laidOut({ looks: [['A1:A200', { bl: 1 }]] }).visibledatarow).toHaveLength(200);
        expect(laidOut({ merges: ['A400:AZ401'] }).visibledatarow).toHaveLength(401);
        expect(laidOut({ merges: ['A400:AZ401'] }).visibledatacolumn).toHaveLength(52);
    });

    const shown = (spec: SheetSpec) => {
        const ctx = laidOut(spec);
        return [ctx.visibledatarow.length, ctx.visibledatacolumn.length];
    };
    const floating = { index: 'a0', x: 0, y: 0, width: 10, height: 10 };
    const marked = (rule: DataValidationRule, range: Rect) => ({
        validation: { v: { order: 'a0', ranges: [range], rule } },
    });

    test('the grid reaches the frozen panes and the last comment', () => {
        const frozen = laidOut({ fields: { frozenRows: 150, frozenColumns: 40 } });
        expect([frozen.visibledatarow.length, frozen.visibledatacolumn.length]).toEqual([150, 40]);
        // The handles sit under the last frozen row and beside the last frozen column, past the default grid.
        expect(getFrozenHandleTop(freezeOf(frozen))).toBe(150 * frozen.defaultrowlen);
        expect(getFrozenHandleLeft(freezeOf(frozen))).toBe(40 * frozen.defaultcollen - 2);
        expect(shown({ records: { comment: { k: { row: 300, column: 2 } } } })).toEqual([301, 26]);
        expect(shown({ records: { comment: { k: { row: 2, column: 60 } } } })).toEqual([100, 61]);
    });

    // As in Google Sheets, a rule over cells is no content: a whole-column list, or an xls file's stray list cell at
    // row 983,062, would lay out a million rows. The default grid and the content say how far the boxes go.
    test('a validation adds no rows or columns, a tick box or list over a whole column included', () => {
        expect(shown({ records: marked(tickBox(), [0, 0, GRID_ROWS - 1, 0]) })).toEqual([100, 26]);
        expect(shown({ records: marked(listRule(['a']), [983061, 30, 983061, 31]) })).toEqual([100, 26]);
        expect(shown({ cells: { A300: 1 }, records: marked(listRule(['a']), [0, 1, GRID_ROWS - 1, 1]) })).toEqual([
            300, 26,
        ]);
    });

    test('the grid reaches the far edge of every image and chart, the lines at their own sizes', () => {
        // 6,090 px down lies on row 305; 3,050 px across on column 31.
        const image = { i: { ...floating, y: 6000, height: 90, mediaName: 'm' } };
        expect(shown({ records: { image } })).toEqual([305, 26]);
        const chart = {
            ...floating,
            x: 3000,
            width: 50,
            ...newChartSpecParts(sampleChartSpec('column')),
        };
        expect(shown({ records: { chart: { c: chart } } })).toEqual([100, 31]);
        // Ten rows of 40 px and five hidden ones put the same edge on row 300.
        const rows: SheetSpec['rows'] = [
            [[0, 9], { size: 40 }],
            [[10, 14], { hidden: 1 }],
        ];
        expect(shown({ rows, records: { image } })).toEqual([300, 26]);
    });

    test('an image past the grid end, or on lines of no size, stops the grid at its last line', () => {
        const far = { image: { i: { ...floating, y: 1e300, x: 1e300, mediaName: 'm' } } };
        expect(shown({ records: far })).toEqual([1_048_576, 16_384]);
        const flat = { image: { i: { ...floating, y: 50, height: 10, mediaName: 'm' } } };
        expect(shown({ fields: { defaultRowHeight: 0 }, records: flat })).toEqual([1_048_576, 26]);
    });

    test('a line past the used part shows nothing, whatever key it holds', () => {
        const ctx = laidOut({
            rows: [
                [[98, 300], { size: 9 }],
                [[301, 1_048_575], { hidden: 1 }],
            ],
            columns: [[[40, 16_383], { hidden: 1 }]],
            records: {
                filter: { f: { rect: [0, 0, 500, 1] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[99, 400]] } },
            },
        });
        expect(ctx.visibledatarow).toHaveLength(100);
        expect(ctx.visibledatacolumn).toHaveLength(26);
        const size = ctx.defaultrowlen;
        expect(ctx.visibledatarow.slice(97)).toEqual([98 * size, 98 * size + 9, 98 * size + 9]);
    });

    test('the selection opens on A1, its box on the merge under it', () => {
        const ctx = laidOut({ merges: ['A1:B2'] });
        expect(ctx.selections).toHaveLength(1);
        expect(ctx.selections?.[0]).toMatchObject({
            row: [0, 0],
            column: [0, 0],
            left: 0,
            top: -1,
            width: 2 * ctx.defaultcollen - 1,
            height: 2 * ctx.defaultrowlen,
        });
    });

    test("the filter's buttons come from the book's filter, one on every shown column of its header row", () => {
        const ctx = laidOut({
            records: { filter: { f: { rect: [1, 0, 10, 3] } } },
            columns: [[[2, 2], { hidden: 1 }]],
        });
        const width = ctx.defaultcollen;
        expect(ctx.filterOptions).toMatchObject({
            startRow: 1,
            endRow: 10,
            startCol: 0,
            endCol: 3,
            left: 0,
            top: ctx.defaultrowlen,
            width: 3 * width - 1,
            height: 10 * ctx.defaultrowlen - 1,
        });
        expect(ctx.filterOptions?.items.map(({ col }) => col)).toEqual([0, 1, 3]);
        expect(ctx.filterOptions?.items[0]).toMatchObject({ left: width - 20, top: ctx.defaultrowlen, width: 20 });
    });

    test('a wider column moves its filter button with its edge', () => {
        const workbook = workbookOf({ records: { filter: { f: { rect: [0, 0, 5, 1] } } } });
        const ctx = bookContext(workbook);
        const left = () => ctx.filterOptions?.items[0].left;
        expect(left()).toBe(ctx.defaultcollen - 20);
        version(
            ctx,
            workbook,
            [{ kind: 'format', sheet: 's1', lines: 'columns', spans: [[0, 0]], set: { size: 200 } }],
            'all',
        );
        expect(left()).toBe(180);
    });

    test('a filter that reaches past the shown grid stops at its edge, and a read-only view has none', () => {
        const rect: Rect = [0, 0, 5000, 100];
        const filter = { f: { rect } };
        expect(laidOut({ records: { filter } }).filterOptions).toMatchObject({ endRow: 99, endCol: 25 });
        expect(laidOut({}).filterOptions).toBeUndefined();
        expect(bookContext(workbookOf({ records: { filter } }), { allowEdit: false }).filterOptions).toBeUndefined();
    });
});

describe('the sheet on screen', () => {
    const three = () =>
        bookContext(
            workbookOf({ id: 'a', fields: { hide: 1 } }, { id: 'b', rows: [[[0, 0], { size: 50 }]] }, { id: 'c' }),
        );

    test('a load opens the first sheet that is shown', () => {
        const ctx = three();
        ctx.currentSheetId = '';
        settleView(ctx, 'all', true);
        expect(ctx.currentSheetId).toBe('b');
        expect(ctx.visibledatarow[0]).toBe(50);
        expect(firstVisibleSheetId(ctx)).toBe('b');
        expect(firstVisibleSheetId(ctx, 'b')).toBe('c');
        expect(firstVisibleSheetId(ctx, 'c')).toBe('b');
    });

    test('a switch lays the new sheet out, keeps what the tab had on the old one, and closes the editor', () => {
        const ctx = three();
        ctx.currentSheetId = 'b';
        settleView(ctx, 'all', true);
        ctx.scrollTop = 120;
        ctx.scrollLeft = 30;
        ctx.selections = [{ row: [3, 3], column: [1, 1] }];
        ctx.editingCellPosition = [3, 1];
        const before = ctx.sheetViewRecord;
        changeSheet(ctx, 'c');
        expect(ctx.currentSheetId).toBe('c');
        expect(ctx.visibledatarow[0]).toBe(ctx.defaultrowlen);
        expect(ctx.editingCellPosition).toEqual([]);
        expect(ctx.scrollRequest).toEqual({ left: 0, top: 0 });
        expect([ctx.scrollLeft, ctx.scrollTop]).toEqual([0, 0]);
        expect(ctx.selections?.[0]).toMatchObject({ row: [0, 0], column: [0, 0] });
        expect(ctx.sheetViewRecord).not.toBe(before);
        changeSheet(ctx, 'b');
        expect(ctx.scrollRequest).toEqual({ left: 30, top: 120 });
        expect([ctx.scrollLeft, ctx.scrollTop]).toEqual([30, 120]);
        expect(ctx.selections?.[0]).toMatchObject({ row: [3, 3], column: [1, 1] });
    });

    test('a switch back to a sheet scrolled into the room it grew lays it out on the scroll it asks for', () => {
        const ctx = three();
        ctx.currentSheetId = 'c';
        Object.assign(ctx, { cellmainHeight: 400, cellmainWidth: 800 });
        settleView(ctx, 'all', true);
        for (let screen = 0; screen < 5; screen += 1) {
            ctx.scrollTop = (ctx.visibledatarow.at(-1) ?? 0) - 200;
            reachView(ctx);
        }
        const left = ctx.scrollTop;
        changeSheet(ctx, 'b');
        expect(ctx.scrollTop).toBe(0);
        changeSheet(ctx, 'c');
        expect(ctx.scrollRequest).toEqual({ left: 0, top: left });
        expect(ctx.scrollTop).toBe(left);
        expect(ctx.visibledatarow.at(-1) ?? 0).toBeGreaterThanOrEqual(left + 400);
    });

    test('a hidden sheet, a missing one and the current one are no switch', () => {
        const ctx = three();
        ctx.currentSheetId = 'b';
        settleView(ctx, 'all', true);
        const { sheetViewRecord } = ctx;
        for (const id of ['a', 'nope', 'b']) changeSheet(ctx, id);
        expect(ctx.currentSheetId).toBe('b');
        expect(ctx.sheetViewRecord).toBe(sheetViewRecord);
    });

    test('a version that names cells leaves the sheet and its layout alone', () => {
        const ctx = three();
        ctx.currentSheetId = 'b';
        settleView(ctx, 'all', true);
        const { visibledatarow, selections } = ctx;
        settleView(ctx, [['b', [0, 0, 5, 5]]], false);
        expect(ctx.visibledatarow).toBe(visibledatarow);
        expect(ctx.selections).toBe(selections);
    });
});

describe('the grid follows the selection and the scroll past its end, as Excel has no end', () => {
    test('an arrow key past the last row or column grows the grid, and the next layout keeps the line selected', () => {
        const ctx = bookContext(workbookOf({}));
        ctx.selections = [{ row: [99, 99], column: [25, 25], row_focus: 99, column_focus: 25 }];
        moveHighlightCell(ctx, 'down', 1);
        moveHighlightCell(ctx, 'right', 2);
        expect(ctx.selections?.[0]).toMatchObject({ row: [100, 100], column: [27, 27] });
        expect([ctx.visibledatarow.length, ctx.visibledatacolumn.length]).toEqual([101, 28]);
        expect(ctx.selections?.[0].top).toBe(100 * ctx.defaultrowlen);
        settleView(ctx, 'all', true);
        expect([ctx.visibledatarow.length, ctx.visibledatacolumn.length]).toEqual([101, 28]);
        ctx.selections = [{ row: [0, 0], column: [0, 0] }];
        settleView(ctx, 'all', true);
        expect([ctx.visibledatarow.length, ctx.visibledatacolumn.length]).toEqual([100, 26]);
    });

    test('a range that ends past the grid lays out a grid that holds it, on both axes', () => {
        const ctx = bookContext(workbookOf({}));
        ctx.selections = [
            { row: [0, 0], column: [0, 0] },
            { row: [50, 300], column: [10, 40] },
        ];
        settleView(ctx, 'all', true);
        expect([ctx.visibledatarow.length, ctx.visibledatacolumn.length]).toEqual([301, 41]);
        expect(ctx.selections?.[1]).toMatchObject({ row: [50, 300], column: [10, 40] });
    });

    test.each<[Axis]>([['column'], ['row']])(
        'a whole %s ends where the grid does as a scroll grows it and comes back',
        (axis) => {
            const ctx = bookContext(workbookOf({}));
            Object.assign(ctx, { cellmainHeight: 400, cellmainWidth: 800 });
            extendWholeLines(ctx, axis, 0);
            const ends = () => {
                const [{ row, column }] = ctx.selections ?? [];
                const lines = axis === 'column' ? ctx.visibledatarow : ctx.visibledatacolumn;
                return [axis === 'column' ? row : column, lines.length];
            };
            const shown = axis === 'column' ? 100 : 26;
            ctx.scrollTop = ctx.visibledatarow[99];
            ctx.scrollLeft = ctx.visibledatacolumn[25];
            reachView(ctx);
            const [grown, lines] = ends();
            expect(lines).toBeGreaterThan(shown);
            expect(grown).toEqual([0, Number(lines) - 1]);
            ctx.scrollTop = 0;
            ctx.scrollLeft = 0;
            settleView(ctx, 'all', true);
            expect(ends()).toEqual([[0, shown - 1], shown]);
        },
    );

    test.each<[Axis]>([['column'], ['row']])('a whole %s keeps the grid laid out up to its focus', (axis) => {
        const ctx = bookContext(workbookOf({}));
        ctx.selections = [{ row: [149, 149], column: [49, 49] }];
        settleView(ctx, 'all', true);
        extendWholeLines(ctx, axis, 0);
        settleView(ctx, 'all', true);
        expect([ctx.visibledatarow.length, ctx.visibledatacolumn.length]).toEqual([150, 50]);
        const [{ top, height, left, width }] = ctx.selections ?? [];
        const [rowHeight, colWidth] = [ctx.defaultrowlen, ctx.defaultcollen];
        expect([top, height, left, width]).toEqual([149 * rowHeight, rowHeight - 1, 49 * colWidth, colWidth - 1]);
    });

    test('Shift and an arrow key stretch the range past the end, and no further than the grid can', () => {
        const ctx = bookContext(workbookOf({}));
        ctx.selections = [{ row: [98, 99], column: [0, 0], row_focus: 98, column_focus: 0 }];
        moveHighlightRange(ctx, 'down', 3);
        expect(ctx.selections?.[0].row).toEqual([98, 102]);
        expect(ctx.visibledatarow).toHaveLength(103);
        ctx.selections = [{ row: [5, 5], column: [0, 0], row_focus: 5, column_focus: 0 }];
        moveHighlightCell(ctx, 'down', GRID_ROWS);
        expect(ctx.selections?.[0].row).toEqual([GRID_ROWS - 1, GRID_ROWS - 1]);
        expect(ctx.visibledatarow).toHaveLength(GRID_ROWS);
    });

    test('a scroll that shows the room past the last line grows the grid a screen past it, and nothing before', () => {
        const ctx = bookContext(workbookOf({}));
        Object.assign(ctx, { cellmainHeight: 400, cellmainWidth: 800 });
        const { visibledatarow } = ctx;
        ctx.scrollTop = ctx.visibledatarow[99] - 400;
        reachView(ctx);
        expect(ctx.visibledatarow).toBe(visibledatarow);
        ctx.scrollTop += 40;
        reachView(ctx);
        expect(ctx.visibledatarow.at(-1)).toBeGreaterThanOrEqual(ctx.scrollTop + 800);
        expect(ctx.visibledatarow.at(-2)).toBeLessThan(ctx.scrollTop + 800);
        expect(ctx.visibledatacolumn).toHaveLength(26);
        ctx.scrollLeft = ctx.visibledatacolumn[25];
        reachView(ctx);
        expect(ctx.visibledatacolumn.at(-1)).toBeGreaterThanOrEqual(ctx.scrollLeft + 1600);
    });
});

describe('what a rule counted is kept until a version changes a cell it reads', () => {
    const book = () =>
        workbookOf(
            {
                cells: { A1: 5, A2: 9, A3: 1, C1: 1, C2: 1, C3: 2 },
                records: {
                    conditionalFormat: {
                        top: rule([[0, 0, 9, 0]]),
                        twice: rule([[0, 2, 9, 2]], {
                            order: 'a1',
                            conditionName: 'duplicateValue',
                            conditionValue: ['0'],
                        }),
                    },
                },
            },
            { cells: { A1: 1 } },
        );

    test('a load styles the largest value and the repeated ones', () => {
        expect(styled(bookContext(book()))).toEqual(['0_2', '1_0', '1_2']);
    });

    test('a version that met the range counts again', () => {
        const workbook = book();
        const ctx = bookContext(workbook);
        styled(ctx);
        version(ctx, workbook, [typed(2, 0, 20)], [['s1', [2, 0, 2, 0]]]);
        expect(styled(ctx)).toEqual(['0_2', '1_2', '2_0']);
    });

    test('a version elsewhere on the sheet, or on another sheet, keeps the count', () => {
        const workbook = book();
        const ctx = bookContext(workbook);
        styled(ctx);
        // The cell changed without the view being told so, which shows the count was kept and not made again.
        version(
            ctx,
            workbook,
            [typed(2, 0, 20)],
            [
                ['s1', [2, 1, 2, 1]],
                ['s2', [0, 0, 9, 9]],
            ],
        );
        expect(styled(ctx)).toEqual(['0_2', '1_0', '1_2']);
        version(ctx, workbook, [], 'all');
        expect(styled(ctx)).toEqual(['0_2', '1_2', '2_0']);
    });

    test('a rule over several ranges counts each range on its own', () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: 4, A2: 4, A3: 7, C1: 4, C2: 7, C3: 9 },
                records: {
                    conditionalFormat: {
                        twice: rule(
                            [
                                [0, 0, 2, 0],
                                [0, 2, 2, 2],
                            ],
                            { conditionName: 'duplicateValue', conditionValue: ['0'] },
                        ),
                    },
                },
            }),
        );
        // 4 and 7 are in both ranges, but only the 4s of the first repeat inside a range.
        expect(styled(ctx)).toEqual(['0_0', '1_0']);
    });

    test('a version that met one rule leaves the other its count', () => {
        const workbook = book();
        const ctx = bookContext(workbook);
        styled(ctx);
        version(ctx, workbook, [typed(2, 0, 20), typed(2, 2, 7)], [['s1', [0, 0, 9, 0]]]);
        expect(styled(ctx)).toEqual(['0_2', '1_2', '2_0']);
        version(ctx, workbook, [], [['s1', [2, 2, 2, 2]]]);
        expect(styled(ctx)).toEqual(['0_2', '1_2', '2_0']);
        version(ctx, workbook, [typed(2, 2, 1)], [['s1', [2, 2, 2, 2]]]);
        expect(styled(ctx)).toEqual(['0_2', '1_2', '2_0', '2_2']);
    });
});

describe('a formula rule is asked at every painted cell', () => {
    const book = () =>
        workbookOf({
            cells: { A1: 5, A2: 1, A3: 9, B1: 3 },
            records: {
                conditionalFormat: {
                    over: rule([[0, 0, 9, 0]], { conditionName: 'formula', conditionValue: ['=RC>R1C2'] }),
                    blank: rule([[0, 3, 2, 3]], { order: 'a1', conditionName: 'formula', conditionValue: ['=RC=""'] }),
                },
            },
        });

    test("each cell asks the rule's key, an empty cell too", () => {
        expect(styled(bookContext(book()))).toEqual(['0_0', '0_3', '1_3', '2_0', '2_3']);
    });

    test('a value the formula reads elsewhere shows at the next paint, with no version naming the rule', () => {
        const workbook = book();
        const ctx = bookContext(workbook);
        styled(ctx);
        version(ctx, workbook, [typed(0, 1, 0)], [['s1', [0, 1, 0, 1]]]);
        expect(styled(ctx)).toEqual(['0_0', '0_3', '1_0', '1_3', '2_0', '2_3']);
    });
});

describe('a chart drawing is kept until a version changes a cell the chart reads', () => {
    const chart = {
        index: 'a0',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        ...newChartSpecParts({
            ...sampleChartSpec('column'),
            series: { one: { ...DEFAULT_CHART_SERIES_STYLE, color: '#2a78d6' } },
            data: {
                source: 'range',
                categories: { sheetId: 's2', row: [0, 2], column: [0, 0] },
                series: [
                    {
                        id: 'one',
                        name: { sheetId: 's1', row: [0, 0], column: [3, 3] },
                        values: { sheetId: 's1', row: [0, 2], column: [1, 1] },
                    },
                ],
            },
        }),
    };
    const book = () =>
        workbookOf(
            { cells: { B1: 1, B2: 2, B3: '=B2+1', D1: 'Points', F1: 4 }, records: { chart: { c: chart } } },
            { cells: { A1: 'x', A2: 'y', A3: 'z' } },
        );
    const drawn = (ctx: Context) => {
        const record = ctx.book.sheet('s1')?.records('chart').get('c');
        if (!record) throw new Error('no chart');
        return sheetChartSvg(ctx, 'c', record);
    };

    test('a version that met no range it reads keeps the drawing, and draws nothing', () => {
        const workbook = book();
        const ctx = bookContext(workbook);
        const first = drawn(ctx);
        const draws = spyOn(chartData, 'renderSheetChartSvg');
        try {
            // The second sheet's change covers the cells the chart reads on the first.
            const elsewhere: Changed = [
                ['s1', [0, 5, 0, 5]],
                ['s2', [0, 1, 9, 9]],
                ['s3', [0, 0, 9, 9]],
            ];
            version(ctx, workbook, [typed(0, 5, 9)], elsewhere);
            expect(drawn(ctx)).toBe(first);
            expect(draws).toHaveBeenCalledTimes(0);
            version(ctx, workbook, [], [['s1', [0, 1, 0, 1]]]);
            drawn(ctx);
            expect(draws).toHaveBeenCalledTimes(1);
        } finally {
            draws.mockRestore();
        }
    });

    const reads: [string, Op, Changed][] = [
        ['a value', typed(0, 1, 50), [['s1', [0, 1, 0, 1]]]],
        // The edit is of B2; the recalc is what names B3, which the chart reads as a value.
        ['a value a recalc changed', typed(1, 1, 50), [['s1', [2, 1, 2, 1]]]],
        ['its name cell', { kind: 'input', sheet: 's1', cells: [[0, 3, { v: 'Renamed' }]] }, [['s1', [0, 3, 0, 3]]]],
        [
            'a category on another sheet',
            { kind: 'input', sheet: 's2', cells: [[1, 0, { v: 'other' }]] },
            [['s2', [0, 0, 5, 0]]],
        ],
        ['everything', typed(0, 1, 50), 'all'],
    ];
    for (const [name, op, changed] of reads) {
        test(`a version that changed ${name} draws again`, () => {
            const workbook = book();
            const ctx = bookContext(workbook);
            const first = drawn(ctx);
            version(ctx, workbook, [op], changed);
            const second = drawn(ctx);
            expect(second).not.toBe(first);
            expect(drawn(ctx)).toBe(second);
        });
    }
});

test('bothChanged adds up what two versions changed, up to more cells than a list is worth', () => {
    const cells = (count: number) => Array.from({ length: count }, (_, row) => ['s1', [row, 0, row, 0]] as const);
    expect(bothChanged(cells(1), [['s2', [4, 4, 4, 4]]])).toEqual([...cells(1), ['s2', [4, 4, 4, 4]]]);
    expect(bothChanged([], 'all')).toBe('all');
    expect(bothChanged('all', [])).toBe('all');
    expect(bothChanged(cells(200), cells(56))).toHaveLength(256);
    expect(bothChanged(cells(200), cells(57))).toBe('all');
});
