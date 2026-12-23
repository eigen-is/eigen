// A pointer's place on the sheet: sheetPoint itself, and the handlers that measured it their own way before it, each
// over the case that was wrong. The grid sits at (300, 200) on the page, away from the top-left corner and from
// fortune-sheet's fixed bar heights, and in the frozen cases column A and rows 1 and 2 stay put over a scrolled sheet.

import { beforeEach, describe, expect, test } from 'bun:test';
import type { Sheet } from '@workspace/lib/sheets';
import type { FieldsOf, Op, SheetFields } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import {
    handleCellAreaDoubleClick,
    handleCellAreaMouseDown,
    handleContextMenu,
} from '../../../state/events/mouse-cell';
import { handleOverlayMouseMove, handleOverlayMouseUp } from '../../../state/events/mouse-drag';
import { handleHeaderMouseDown } from '../../../state/events/mouse-header';
import { handleFreezeHandleMouseDown, handleSizeHandleMouseDown } from '../../../state/events/mouse-resize';
import { createDropCellRange, onDropCellSelect } from '../../../state/modules/drop-cell';
import { rangeDrag, rangeDragColumn, rangeDragRow } from '../../../state/modules/formula-range';
import { getCellRowColumn } from '../../../state/modules/hyperlink';
import { sheetPoint } from '../../../state/modules/location';
import { onCellsMove, onCellsMoveStart } from '../../../state/modules/move-cells';
import { normalizeSelection } from '../../../state/modules/selection';
import { cellRange, wholeLineRange } from '../../../state/modules/selection-geometry';
import type { SheetsContext } from '../factories/context';
import { loaded, workbookContextFactory } from '../factories/context';
import { gridElements } from '../factories/grid-dom';
import { tickBox, validationsByCell } from '../factories/validations';

installHappyDom();

const LEFT = 300;
const TOP = 200;
const WIDTH = 700;
const HEIGHT = 500;
const COLUMN = 74;
const ROW = 20;

const FROZEN = { type: 'rangeBoth', range: { row_focus: 1, column_focus: 0 } } as const;

function cellAreaAt(scrollLeft = 0, scrollTop = 0) {
    const { scrollEl } = gridElements();
    scrollEl.getBoundingClientRect = () => ({ left: LEFT, top: TOP, width: WIDTH, height: HEIGHT }) as DOMRect;
    scrollEl.scrollLeft = scrollLeft;
    scrollEl.scrollTop = scrollTop;
    return scrollEl;
}

function grid(frozen?: Sheet['frozen']): SheetsContext {
    const size = 40;
    const ctx = workbookContextFactory({
        visibledatarow: Array.from({ length: size }, (_, i) => (i + 1) * ROW),
        visibledatacolumn: Array.from({ length: size }, (_, i) => (i + 1) * COLUMN),
    });
    ctx.sheets[0].data = Array.from({ length: size }, () => Array.from({ length: size }, () => null));
    ctx.sheets[0].frozen = frozen;
    return loaded(ctx);
}

const at = (viewX: number, viewY: number) =>
    ({
        clientX: LEFT + viewX,
        clientY: TOP + viewY,
        button: 0,
        preventDefault: () => {},
        stopPropagation: () => {},
    }) as MouseEvent;

const noElements = () => gridElements().container;
const noInput = () => gridElements().container;

describe('sheetPoint', () => {
    test('measures from the cell area and adds the scroll', () => {
        const point = sheetPoint(grid(), at(30, 50), cellAreaAt(148, 400));
        expect(point).toEqual({
            viewX: 30,
            viewY: 50,
            width: WIDTH,
            height: HEIGHT,
            x: 178,
            y: 450,
            inside: true,
            pane: 'main',
        });
    });

    test('a frozen column keeps its place on the sheet, and the other axis still scrolls', () => {
        const point = sheetPoint(grid(FROZEN), at(30, 50), cellAreaAt(148, 400));
        expect([point.x, point.y, point.pane]).toEqual([30, 450, 'cols']);
    });

    test('frozen rows keep their place on the sheet, and the other axis still scrolls', () => {
        const point = sheetPoint(grid(FROZEN), at(100, 30), cellAreaAt(148, 400));
        expect([point.x, point.y, point.pane]).toEqual([248, 30, 'rows']);
    });

    test('the corner of the panes stays put on both axes', () => {
        const point = sheetPoint(grid(FROZEN), at(30, 30), cellAreaAt(148, 400));
        expect([point.x, point.y, point.pane]).toEqual([30, 30, 'corner']);
    });

    test('the frozen pane ends at its far edge', () => {
        const ctx = grid(FROZEN);
        expect(sheetPoint(ctx, at(COLUMN - 1, 100), cellAreaAt(148)).pane).toBe('cols');
        expect(sheetPoint(ctx, at(COLUMN, 100), cellAreaAt(148)).pane).toBe('main');
    });

    test('a sheet frozen elsewhere reads as the sheet the pointer is on', () => {
        const ctx = grid();
        ctx.sheets.push({ ...ctx.sheets[0], id: 'other_sheet', name: 'other', frozen: FROZEN });
        loaded(ctx);
        expect(sheetPoint(ctx, at(30, 30), cellAreaAt(148, 400)).pane).toBe('main');
    });

    test('inside covers the cell area and nothing past its edges', () => {
        const ctx = grid();
        const inside = (viewX: number, viewY: number) => sheetPoint(ctx, at(viewX, viewY), cellAreaAt()).inside;
        expect(inside(0, 0)).toBe(true);
        expect(inside(WIDTH - 1, HEIGHT - 1)).toBe(true);
        expect(inside(-1, 10)).toBe(false);
        expect(inside(10, -1)).toBe(false);
        expect(inside(WIDTH, 10)).toBe(false);
        expect(inside(10, HEIGHT)).toBe(false);
    });
});

describe('the link card', () => {
    test('over a frozen column of a scrolled sheet reads the frozen cell, not the one scrolled under it', () => {
        expect(getCellRowColumn(grid(FROZEN), at(30, 50), cellAreaAt(148, 400))).toEqual({ r: 22, c: 0 });
    });

    test('past the last column or below the last row reads no cell, not the last one', () => {
        const end = cellAreaAt(40 * COLUMN - WIDTH, 40 * ROW - HEIGHT + 100);
        expect(getCellRowColumn(grid(), at(WIDTH - 5, HEIGHT - 105), end)).toEqual({ r: 39, c: 39 });
        expect(getCellRowColumn(grid(), at(WIDTH - 5, HEIGHT - 95), end)).toBeUndefined();
        const wide = cellAreaAt(40 * COLUMN - WIDTH + 100);
        expect(getCellRowColumn(grid(), at(WIDTH - 95, 5), wide)).toBeUndefined();
    });
});

describe('a formula range drag', () => {
    let ctx: SheetsContext;
    const selected = () => ctx.picker.picked;
    beforeEach(() => {
        ctx = grid();
        ctx.picker.picked = {
            row: [0, 0],
            column: [0, 0],
            row_focus: 0,
            column_focus: 0,
            left: 0,
            top: 0,
            width: 73,
            height: 19,
            left_move: 0,
            top_move: 0,
            width_move: 73,
            height_move: 19,
        };
    });

    test('over a row header picks the row under the pointer, wherever the grid sits on the page', () => {
        rangeDragRow(ctx, at(-10, 2 * ROW + 5), noInput(), cellAreaAt(), noElements());
        expect(selected()?.row).toEqual([0, 2]);
    });

    test('over a row header follows the scroll', () => {
        rangeDragRow(ctx, at(-10, 5), noInput(), cellAreaAt(0, 10 * ROW), noElements());
        expect(selected()?.row).toEqual([0, 10]);
    });

    test('over a column header picks the column under the pointer, wherever the grid sits on the page', () => {
        rangeDragColumn(ctx, at(2 * COLUMN + 5, -10), noInput(), cellAreaAt(), noElements());
        expect(selected()?.column).toEqual([0, 2]);
    });

    test('over frozen rows picks the frozen row, not the one scrolled under it', () => {
        ctx.sheets[0].frozen = FROZEN;
        loaded(ctx);
        rangeDragRow(ctx, at(-10, ROW + 5), noInput(), cellAreaAt(0, 10 * ROW), noElements());
        expect(selected()?.row).toEqual([0, 1]);
    });

    test('over a frozen column picks the frozen column, not the one scrolled under it', () => {
        ctx.sheets[0].frozen = FROZEN;
        loaded(ctx);
        rangeDrag(ctx, at(5, 100), noInput(), cellAreaAt(3 * COLUMN), noElements());
        expect(selected()?.column).toEqual([0, 0]);
    });

    // E5 is pressed, and a fast pointer passes it with no move event on its own row or column.
    test('that jumps past the pressed cell and back keeps that cell as its anchor', () => {
        ctx.picker.picked = cellRange([4 * ROW, 5 * ROW, 4, 4], [4 * COLUMN, 5 * COLUMN, 4, 4]);
        const picks = [8, 1, 7].map((line) => {
            rangeDrag(ctx, at(line * COLUMN + 5, line * ROW + 5), noInput(), cellAreaAt(), noElements());
            return `rows ${selected()?.row} columns ${selected()?.column}`;
        });
        expect(picks).toEqual(['rows 4,8 columns 4,8', 'rows 1,4 columns 1,4', 'rows 4,7 columns 4,7']);
    });

    test.each([
        ['row', rangeDragRow],
        ['column', rangeDragColumn],
    ] as const)('over the %s headers keeps the pressed line too', (axis, drag) => {
        const size = axis === 'row' ? ROW : COLUMN;
        ctx.picker.picked = wholeLineRange(ctx, axis, [4, 4], 4 * size, size - 1, 4);
        const lines = [8, 1, 7].map((line) => {
            drag(ctx, at(line * COLUMN + 5, line * ROW + 5), noInput(), cellAreaAt(), noElements());
            return selected()?.[axis];
        });
        expect(lines).toEqual([
            [4, 8],
            [1, 4],
            [4, 7],
        ]);
    });

    test('from a merge keeps the whole merge on either side of it', () => {
        ctx.sheets[0].config = { merge: { '4_4': { r: 4, c: 4, rs: 2, cs: 2 } } };
        loaded(ctx);
        ctx.picker.picked = cellRange([4 * ROW, 6 * ROW, 4, 5], [4 * COLUMN, 6 * COLUMN, 4, 5]);
        const rows = [8, 1, 5].map((line) => {
            rangeDrag(ctx, at(4 * COLUMN + 5, line * ROW + 5), noInput(), cellAreaAt(), noElements());
            return selected()?.row;
        });
        expect(rows).toEqual([
            [4, 8],
            [1, 5],
            [4, 5],
        ]);
    });
});

describe('a cell move', () => {
    test('the preview near an edge draws the range where the drop lands it', () => {
        const ctx = grid();
        ctx.cellSelectMoving = true;
        ctx.cellSelectMoveIndex = [0, 10];
        ctx.selections = [
            { row: [5, 5], column: [0, 0], row_focus: 5, column_focus: 0 },
            { row: [0, 0], column: [10, 11], row_focus: 0, column_focus: 10 },
        ];
        const container = noElements();
        const preview = container.ownerDocument.createElement('div');
        preview.className = 'sheet-cell-selected-move';
        container.append(preview);
        onCellsMove(ctx, ctx.getRefs().globalCache, at(WIDTH - 5, 5), cellAreaAt(), container);
        expect(preview.style.left).toBe(`${9 * COLUMN}px`);
        expect(preview.style.width).toBe(`${2 * COLUMN - 2}px`);
    });

    test('grabbed in a frozen column remembers the cell it grabbed there', () => {
        const ctx = grid(FROZEN);
        ctx.selections = [{ row: [0, 9], column: [0, 5], row_focus: 0, column_focus: 0 }];
        onCellsMoveStart(ctx, ctx.getRefs().globalCache, at(5, 100), cellAreaAt(3 * COLUMN), noElements());
        expect(ctx.cellSelectMoveIndex[1]).toBe(0);
    });
});

describe('a fill drag', () => {
    test('pressed in a frozen column of a scrolled sheet starts from the frozen cell', () => {
        const ctx = grid(FROZEN);
        const container = noElements();
        const preview = container.ownerDocument.createElement('div');
        preview.className = 'sheet-cell-selected-extend';
        container.append(preview);
        createDropCellRange(ctx, at(5, 105), cellAreaAt(3 * COLUMN), container);
        expect([preview.style.left, preview.style.top]).toEqual(['0px', `${5 * ROW}px`]);
    });

    test('dragged onto a frozen row of a scrolled sheet reads the frozen row', () => {
        const ctx = grid(FROZEN);
        ctx.selections = [
            {
                row: [12, 12],
                column: [3, 3],
                row_focus: 12,
                column_focus: 3,
                left_move: 222,
                top_move: 240,
                width_move: 73,
                height_move: 19,
            },
        ];
        const container = noElements();
        const preview = container.ownerDocument.createElement('div');
        preview.className = 'sheet-cell-selected-extend';
        container.append(preview);
        onDropCellSelect(ctx, at(3 * COLUMN + 5, 5), cellAreaAt(0, 10 * ROW), container);
        // The preview runs up to row 1 on the frozen pane, not to row 11 scrolled under it.
        expect(preview.style.top).toBe('0px');
    });
});

describe('a header press', () => {
    test('a press on a row header picks the row at the same place the cells do', () => {
        const ctx = grid();
        const cellInput = noInput();
        handleHeaderMouseDown(
            ctx,
            () => true,
            ctx.getRefs().globalCache,
            at(-10, ROW - 1),
            cellAreaAt(),
            cellInput,
            null,
            'row',
        );
        expect(ctx.selections?.[0]?.row).toEqual([0, 0]);
    });

    test('a resize grab reads the column it is on in a frozen pane of a scrolled sheet', () => {
        const ctx = grid(FROZEN);
        handleSizeHandleMouseDown(ctx, at(COLUMN - 2, -10), 'columns', noElements(), cellAreaAt(5 * COLUMN));
        expect(ctx.colsResizeStart[1]).toBe(0);
    });
});

describe('a release of a line drag', () => {
    // Releases the drag at `point` over the cell area `area`, and gives the ops of the batch it applied.
    const released = (ctx: SheetsContext, point: MouseEvent, area = cellAreaAt()) => {
        const batches: Op[][] = [];
        const apply = (ops: Op[]) => batches.push(ops) > 0;
        handleOverlayMouseUp(ctx, apply, ctx.getRefs().globalCache, point, area, noElements(), null, null);
        return batches;
    };
    const frozen = (set: FieldsOf<SheetFields>): Op[][] => [
        [{ kind: 'record', sheet: 'id_1', type: 'sheet', id: 'id_1', set }],
    ];
    const twoColumns = { type: 'rangeColumn', range: { row_focus: 0, column_focus: 1 } } as const;

    test('of a row resize stops at the bottom of the view', () => {
        const ctx = grid();
        ctx.rowsResizing = true;
        ctx.rowsResizeStart = [TOP + HEIGHT - 10, 2];
        expect(released(ctx, at(0, HEIGHT + 100))).toEqual([
            [
                {
                    kind: 'format',
                    sheet: 'id_1',
                    lines: 'rows',
                    spans: [[2, 2]],
                    set: { size: ctx.defaultrowlen + 10, custom: 1 },
                },
            ],
        ]);
    });

    test('of a column resize stops short of the right edge of the view, and a press with no move is none', () => {
        const ctx = grid();
        ctx.colsResizing = true;
        ctx.colsResizeStart = [LEFT + WIDTH - 64, 2];
        expect(released(ctx, at(WIDTH + 100, 0))).toEqual([
            [
                {
                    kind: 'format',
                    sheet: 'id_1',
                    lines: 'columns',
                    spans: [[2, 2]],
                    set: { size: ctx.defaultcollen + 10, custom: 1 },
                },
            ],
        ]);
        ctx.colsResizing = true;
        ctx.colsResizeStart = [LEFT + 100, 2];
        expect(released(ctx, at(100, 0))).toEqual([]);
    });

    test('of a column freeze inside the frozen pane of a scrolled sheet ends the pane where it was dropped', () => {
        const ctx = grid(twoColumns);
        ctx.colsFreezeDragging = true;
        expect(released(ctx, at(COLUMN + 5, 100), cellAreaAt(10 * COLUMN))).toEqual(frozen({ frozenColumns: 1 }));
        expect(ctx.colsFreezeDragging).toBe(false);
    });

    test('of a column freeze at the header edge of a scrolled sheet stops freezing and keeps the rows', () => {
        const ctx = grid({ type: 'rangeBoth', range: { row_focus: 3, column_focus: 1 } });
        ctx.colsFreezeDragging = true;
        expect(released(ctx, at(-20, 100), cellAreaAt(10 * COLUMN))).toEqual(frozen({ frozenColumns: null }));
    });

    test('of a column freeze pressed on the edge of the pane and not moved freezes what it did', () => {
        const ctx = grid(twoColumns);
        ctx.colsFreezeDragging = true;
        expect(released(ctx, at(2 * COLUMN + 1, 100), cellAreaAt(10 * COLUMN))).toEqual([]);
    });

    test('of a row freeze pressed on the edge of the pane and not moved freezes what it did', () => {
        const ctx = grid(FROZEN);
        ctx.rowsFreezeDragging = true;
        expect(released(ctx, at(-10, 2 * ROW + 1), cellAreaAt(0, 10 * ROW))).toEqual([]);
    });

    test('of a row freeze on a scrolled sheet ends the pane where it was dropped, and keeps the columns', () => {
        const ctx = grid(FROZEN);
        ctx.rowsFreezeDragging = true;
        expect(released(ctx, at(-10, ROW + 5), cellAreaAt(0, 10 * ROW))).toEqual(frozen({ frozenRows: 1 }));
    });

    test.each([
        ['cols', 'a pane', FROZEN, at(4 * COLUMN + 5, -10), { frozenColumns: 4 }],
        ['cols', 'nothing', undefined, at(4 * COLUMN + 5, -10), { frozenColumns: 4 }],
        ['rows', 'a pane', FROZEN, at(-10, 6 * ROW + 5), { frozenRows: 6 }],
        ['rows', 'nothing', undefined, at(-10, 6 * ROW + 5), { frozenRows: 6 }],
    ] as const)(
        'of the %s dragged out on a scrolled sheet with %s frozen freezes the first lines up to it',
        (axis, _, start, point, set) => {
            const ctx = grid(start);
            ctx[`${axis}FreezeDragging`] = true;
            ctx.scrolling = true;
            const area = cellAreaAt(10 * COLUMN, 10 * ROW);
            handleOverlayMouseMove(ctx, ctx.getRefs().globalCache, point, noInput(), area, noElements());
            expect(released(ctx, point, area)).toEqual(frozen(set));
        },
    );

    test('of a freeze dropped past the edge of the view freezes no more than fits in it', () => {
        const ctx = grid();
        ctx.colsFreezeDragging = true;
        expect(released(ctx, at(WIDTH + 5 * COLUMN, -10))).toEqual(frozen({ frozenColumns: 9 }));
        ctx.rowsFreezeDragging = true;
        expect(released(ctx, at(-10, HEIGHT + 5 * ROW))).toEqual(frozen({ frozenRows: HEIGHT / ROW }));
    });

    test('of a row freeze dropped past hidden rows counts them', () => {
        const ctx = grid();
        // Rows 2 and 3 are hidden, so row 4 shows right under row 1.
        ctx.visibledatarow = [1, 1, 1, 2, 3, 4, 5, 6].map((shown) => shown * ROW);
        ctx.rowsFreezeDragging = true;
        expect(released(ctx, at(-10, 2 * ROW - 5), cellAreaAt(0, 3 * ROW))).toEqual(frozen({ frozenRows: 4 }));
    });

    test('of a freeze on a sheet that is gone still ends the drags', () => {
        const ctx = grid(FROZEN);
        ctx.currentSheetId = 'gone';
        ctx.colsFreezeDragging = true;
        ctx.rowsFreezeDragging = true;
        expect(released(ctx, at(0, 0))).toEqual([]);
        expect([ctx.colsFreezeDragging, ctx.rowsFreezeDragging]).toEqual([false, false]);
    });
});

describe('a mouse move over the grid', () => {
    test('off the cell area marks no glyph and no filter button', () => {
        const ctx = grid();
        ctx.filterButtonHover = 2;
        ctx.cellGlyphHover = 'dropdown';
        // Over the column header with a small scroll, the sheet position alone would land on the button.
        ctx.filterOptions = {
            startRow: 0,
            endRow: 5,
            startCol: 0,
            endCol: 5,
            left: 0,
            top: 0,
            width: 444,
            height: 120,
            items: [{ col: 0, left: 0, top: 0, width: 74, height: 20 }],
        };
        handleOverlayMouseMove(ctx, ctx.getRefs().globalCache, at(10, -5), noInput(), cellAreaAt(0, 10), noElements());
        expect(ctx.filterButtonHover).toBeUndefined();
        expect(ctx.cellGlyphHover).toBeUndefined();
    });
});

describe('the frozen and scrolled cases of each remaining handler', () => {
    const selectedCell = (ctx: SheetsContext) => ctx.selections?.[0];
    const scrolled = () => cellAreaAt(3 * COLUMN, 10 * ROW);

    test('a press in a frozen column selects the frozen cell and asks for no scroll', () => {
        const ctx = grid(FROZEN);
        ctx.editingCellPosition = [];
        ctx.scrollLeft = 3 * COLUMN;
        ctx.scrollTop = 10 * ROW;
        handleCellAreaMouseDown(ctx, () => true, ctx.getRefs().globalCache, at(5, 2 * ROW + 5), noInput(), scrolled());
        expect(selectedCell(ctx)?.column).toEqual([0, 0]);
        expect(selectedCell(ctx)?.row).toEqual([12, 12]);
        expect(ctx.scrollRequest).toBeUndefined();
    });

    // A drag past the view's end lays out more rows while the button is down.
    test('a drag from a column header keeps every row as the grid grows, and one over every row can shrink', () => {
        const drag = (lastRow: number, column_select: boolean) => {
            const ctx = grid();
            ctx.editingCellPosition = [];
            ctx.selections = normalizeSelection(ctx, [{ row: [0, lastRow], column: [0, 0], column_select }]);
            ctx.selectionActive = true;
            const { globalCache } = ctx.getRefs();
            handleOverlayMouseMove(ctx, globalCache, at(COLUMN + 5, ROW + 5), noInput(), cellAreaAt(0), noElements());
            return ctx.selections?.[0];
        };
        // The grid shows 40 rows, and showed 39 as the header was pressed.
        expect(drag(38, true)).toMatchObject({ row: [0, 39], column: [0, 1] });
        expect(drag(39, false)).toMatchObject({ row: [0, 1], column: [0, 1] });
    });

    test('a press on a cell cut off by the scroll asks to bring it back', () => {
        const ctx = grid();
        ctx.editingCellPosition = [];
        ctx.scrollLeft = COLUMN + 10;
        handleCellAreaMouseDown(
            ctx,
            () => true,
            ctx.getRefs().globalCache,
            at(5, 5),
            noInput(),
            cellAreaAt(COLUMN + 10),
        );
        expect(ctx.scrollRequest).toEqual({ left: COLUMN });
    });

    test('a press that reaches the cell area from outside its rect selects nothing', () => {
        const ctx = grid();
        ctx.editingCellPosition = [];
        ctx.selections = [];
        handleCellAreaMouseDown(ctx, () => true, ctx.getRefs().globalCache, at(-5, 5), noInput(), cellAreaAt());
        expect(ctx.selections).toEqual([]);
    });

    test('a double click reads the frozen cell, so a frozen tick box opens no editor', () => {
        const ctx = grid(FROZEN);
        ctx.editingCellPosition = [];
        ctx.sheets[0].dataValidations = validationsByCell({
            '12_0': tickBox(),
        });
        loaded(ctx);
        ctx.selections = [{ row: [12, 12], column: [0, 0], row_focus: 12, column_focus: 0 }];
        handleCellAreaDoubleClick(ctx, at(5, 2 * ROW + 5), scrolled());
        expect(ctx.editingCellPosition).toEqual([]);
    });

    test('a right click reads the pane in each area', () => {
        const point = (viewX: number, viewY: number) => {
            const { clientX, clientY } = at(viewX, viewY);
            return { clientX, clientY };
        };
        const cell = grid(FROZEN);
        handleContextMenu(cell, point(5, 2 * ROW + 5), scrolled(), 'cell');
        expect(selectedCell(cell)?.column).toEqual([0, 0]);
        expect(selectedCell(cell)?.row).toEqual([12, 12]);

        const row = grid(FROZEN);
        handleContextMenu(row, point(-10, ROW + 5), scrolled(), 'rowHeader');
        expect(selectedCell(row)?.row).toEqual([1, 1]);

        const column = grid(FROZEN);
        handleContextMenu(column, point(5, -10), scrolled(), 'columnHeader');
        expect(selectedCell(column)?.column).toEqual([0, 0]);
    });

    test('a column header press reads the frozen column', () => {
        const ctx = grid(FROZEN);
        handleHeaderMouseDown(
            ctx,
            () => true,
            ctx.getRefs().globalCache,
            at(5, -10),
            scrolled(),
            noInput(),
            null,
            'column',
        );
        expect(selectedCell(ctx)?.column).toEqual([0, 0]);
    });

    test('a row resize grab reads the row it is on in a frozen pane', () => {
        const ctx = grid(FROZEN);
        handleSizeHandleMouseDown(ctx, at(-10, ROW - 2), 'rows', noElements(), scrolled());
        expect(ctx.rowsResizeStart[1]).toBe(0);
    });

    test('a column header drag while composing reads the frozen column', () => {
        const ctx = grid(FROZEN);
        ctx.picker.picked = {
            row: [0, 0],
            column: [0, 0],
            row_focus: 0,
            column_focus: 0,
            left: 0,
            top: 0,
            width: 73,
            height: 19,
            left_move: 0,
            top_move: 0,
            width_move: 73,
            height_move: 19,
        };
        rangeDragColumn(ctx, at(5, -10), noInput(), scrolled(), noElements());
        expect(ctx.picker.picked?.column).toEqual([0, 0]);
    });

    test('a cell move draws its preview on the frozen column it is over', () => {
        const ctx = grid(FROZEN);
        ctx.cellSelectMoving = true;
        ctx.cellSelectMoveIndex = [0, 3];
        ctx.selections = [{ row: [0, 0], column: [3, 3], row_focus: 0, column_focus: 3 }];
        const container = noElements();
        const preview = container.ownerDocument.createElement('div');
        preview.className = 'sheet-cell-selected-move';
        container.append(preview);
        onCellsMove(ctx, ctx.getRefs().globalCache, at(5, 5), scrolled(), container);
        expect(preview.style.left).toBe('0px');
    });

    test('a freeze drop on a sheet that is gone still ends the other drags', () => {
        const ctx = grid(FROZEN);
        ctx.currentSheetId = 'gone';
        ctx.colsFreezeDragging = true;
        ctx.rowsFreezeDragging = true;
        handleOverlayMouseUp(
            ctx,
            () => true,
            ctx.getRefs().globalCache,
            at(0, 0),
            cellAreaAt(),
            noElements(),
            null,
            null,
        );
        expect(ctx.colsFreezeDragging).toBe(false);
        expect(ctx.rowsFreezeDragging).toBe(false);
    });
});

describe('a resize', () => {
    test('moves its line under the pointer on the main pane, and its handle in the frozen pane', () => {
        const ctx = grid(FROZEN);
        ctx.colsResizing = true;
        ctx.scrolling = true;
        ctx.colsResizeStart = [0, 0];
        const container = noElements();
        const line = container.ownerDocument.createElement('div');
        line.className = 'sheet-change-size-line';
        const handle = container.ownerDocument.createElement('div');
        handle.className = 'sheet-cols-change-size';
        container.append(line, handle);
        handleOverlayMouseMove(ctx, ctx.getRefs().globalCache, at(50, -5), noInput(), cellAreaAt(148), container);
        expect(line.style.left).toBe('198px');
        expect(handle.style.left).toBe('48px');
    });
});

describe('a grab on a header edge or a freeze bar', () => {
    function withLines() {
        const container = noElements();
        const size = container.ownerDocument.createElement('div');
        size.className = 'sheet-change-size-line';
        const freeze = container.ownerDocument.createElement('div');
        freeze.className = 'sheet-freeze-drag-line';
        container.append(size, freeze);
        return { container, size, freeze };
    }

    test('keeps an open edit, and lays its line along the axis it resizes', () => {
        const ctx = grid();
        ctx.editingCellPosition = [2, 2];
        const { container, size } = withLines();
        handleSizeHandleMouseDown(ctx, at(COLUMN - 2, -10), 'columns', container, cellAreaAt());
        expect([ctx.editingCellPosition, ctx.colsResizing, ctx.colsResizeStart]).toEqual([
            [2, 2],
            true,
            [LEFT + 72, 0],
        ]);
        expect([size.style.left, size.style.top, size.style.width, size.style.borderWidth]).toEqual([
            `${COLUMN}px`,
            '0px',
            '1px',
            '0px 1px 0px 0px',
        ]);
        handleSizeHandleMouseDown(ctx, at(-10, ROW - 2), 'rows', container, cellAreaAt());
        expect([ctx.editingCellPosition, ctx.rowsResizing, ctx.rowsResizeStart]).toEqual([[2, 2], true, [TOP + 18, 0]]);
        expect([size.style.top, size.style.left, size.style.height, size.style.width]).toEqual([
            `${ROW}px`,
            '0px',
            '1px',
            `${WIDTH}px`,
        ]);
    });

    test('while a formula waits for a reference, resizes neither axis', () => {
        const ctx = grid();
        ctx.editingCellPosition = [2, 2];
        ctx.picker.started = true;
        handleSizeHandleMouseDown(ctx, at(COLUMN - 2, -10), 'columns', noElements(), cellAreaAt());
        handleSizeHandleMouseDown(ctx, at(-10, ROW - 2), 'rows', noElements(), cellAreaAt());
        expect([ctx.colsResizing, ctx.rowsResizing, ctx.editingCellPosition]).toEqual([false, false, [2, 2]]);
    });

    test('a freeze bar keeps an open edit, and lays both lines 3 px before the edge', () => {
        const ctx = grid();
        ctx.editingCellPosition = [2, 2];
        const { container, size, freeze } = withLines();
        handleFreezeHandleMouseDown(ctx, at(-10, ROW + 5), 'rows', container, cellAreaAt());
        expect([ctx.editingCellPosition, ctx.rowsFreezeDragging]).toEqual([[2, 2], true]);
        expect([freeze.style.top, freeze.style.borderWidth, size.style.top, size.style.borderWidth]).toEqual([
            `${2 * ROW - 3}px`,
            '0px 0px 3px',
            `${2 * ROW - 3}px`,
            '0px 0px 1px',
        ]);
        handleFreezeHandleMouseDown(ctx, at(COLUMN + 5, -10), 'columns', container, cellAreaAt());
        expect([ctx.colsFreezeDragging, freeze.style.left, freeze.style.height]).toEqual([
            true,
            `${2 * COLUMN - 3}px`,
            `${HEIGHT}px`,
        ]);
    });
});

describe('a freeze line drag', () => {
    const drag = (axis: 'cols' | 'rows', event: MouseEvent) => {
        const ctx = grid(FROZEN);
        ctx[`${axis}FreezeDragging`] = true;
        ctx.scrolling = true;
        const container = noElements();
        const element = (className: string) => {
            const el = container.ownerDocument.createElement('div');
            el.className = className;
            container.append(el);
            return el.style;
        };
        const handle = element(`sheet-${axis}-freeze-handle`);
        const line = element('sheet-freeze-drag-line');
        const pointer = element('sheet-change-size-line');
        const cellArea = cellAreaAt(148, 400);
        handleOverlayMouseMove(ctx, ctx.getRefs().globalCache, event, noInput(), cellArea, container);
        return { handle, line, pointer, scroll: [cellArea.scrollLeft, cellArea.scrollTop] };
    };

    test('of the columns scrolls back to the first column, with its lines and handle at the pointer', () => {
        const { handle, line, pointer, scroll } = drag('cols', at(3 * COLUMN + 5, -5));
        expect(scroll).toEqual([0, 400]);
        expect([handle.left, pointer.left, line.left]).toEqual(['227px', '227px', `${3 * COLUMN - 2}px`]);
    });

    test('of the rows scrolls back to the first row, with its lines and handle at the pointer', () => {
        const { handle, line, pointer, scroll } = drag('rows', at(-5, 4 * ROW + 5));
        expect(scroll).toEqual([148, 0]);
        expect([handle.top, pointer.top, line.top]).toEqual(['85px', '85px', `${4 * ROW - 2}px`]);
    });

    test('past an edge of the grid does not scroll the other axis', () => {
        expect(drag('cols', at(50, HEIGHT + 40)).scroll).toEqual([0, 400]);
        expect(drag('rows', at(WIDTH + 40, 50)).scroll).toEqual([148, 0]);
    });
});

describe('a drag past an edge', () => {
    const dragged = () => {
        const ctx = grid();
        ctx.selectionActive = true;
        ctx.scrolling = true;
        ctx.selections = [];
        return ctx;
    };

    test('scrolls the grid by half the distance past the edge', () => {
        const ctx = dragged();
        const cellArea = cellAreaAt();
        handleOverlayMouseMove(ctx, ctx.getRefs().globalCache, at(10, HEIGHT + 40), noInput(), cellArea, noElements());
        expect(cellArea.scrollTop).toBe(30);
    });

    test('above the column headers scrolls up, and over them does not', () => {
        const ctx = dragged();
        ctx.scrollTop = 200;
        const cellArea = cellAreaAt(0, 200);
        const move = (viewY: number) =>
            handleOverlayMouseMove(ctx, ctx.getRefs().globalCache, at(10, viewY), noInput(), cellArea, noElements());
        move(-10);
        expect(cellArea.scrollTop).toBe(200);
        move(-40);
        expect(cellArea.scrollTop).toBe(190);
    });
});
