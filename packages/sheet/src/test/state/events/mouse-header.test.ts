import { describe, expect, test } from 'bun:test';
import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import type { Op, Rect } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { Context } from '../../../state/context';
import { handleOverlayMouseMove } from '../../../state/events/mouse-drag';
import { handleHeaderMouseDown } from '../../../state/events/mouse-header';
import { handleSizeHandleMouseDown } from '../../../state/events/mouse-resize';
import { activeCell, cellSelection, normalizeSelection, selectedRanges } from '../../../state/modules/selection';
import type { GlobalCache } from '../../../state/types';
import { workbookContextFactory } from '../factories/context';
import { stubMeasuringCanvas } from '../factories/measuring-canvas';

stubMeasuringCanvas(installHappyDom());

function composingFormula(): Context {
    const ctx = workbookContextFactory();
    ctx.editingCellPosition = [0, 0];
    ctx.picker.started = true;
    ctx.formulaRangeHighlight = [];
    return ctx;
}

type Press = {
    line?: number;
    pressClosedMenu?: boolean;
    cellInput?: HTMLDivElement;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    apply?: (ops: Op[]) => boolean;
};

const cacheWith = (pressClosedMenu = false): GlobalCache => ({
    scrollLeft: 0,
    scrollTop: 0,
    scrollListeners: new Set(),
    linkCardHeld: { current: false },
    pressClosedMenu,
});

function cellArea() {
    const area = document.createElement('div');
    area.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    return area;
}

function press(axis: 'row' | 'column', ctx: Context, options: Press = {}) {
    const { pressClosedMenu, cellInput = document.createElement('div'), apply = () => true } = options;
    let prevented = false;
    const { line = 1, ctrlKey = false, shiftKey = false } = options;
    const [clientX, clientY] = [line * 74 + 26, line * 20 + 10];
    const event = new MouseEvent('mousedown', { button: 0, clientX, clientY, ctrlKey, shiftKey });
    event.preventDefault = () => {
        prevented = true;
    };
    handleHeaderMouseDown(ctx, apply, cacheWith(pressClosedMenu), event, cellArea(), cellInput, null, axis);
    return prevented;
}

// Moves the pointer along the header strip to a line, with the button still down.
function dragTo(axis: 'row' | 'column', ctx: Context, line: number) {
    const [clientX, clientY] = axis === 'row' ? [-10, line * 20 + 10] : [line * 74 + 26, -10];
    const event = new MouseEvent('mousemove', { clientX, clientY });
    const div = document.createElement('div');
    handleOverlayMouseMove(ctx, cacheWith(), event, div, cellArea(), div);
}

describe.each(['column', 'row'] as const)('a press on a %s header', (axis) => {
    // The menu bar's menus leave the page live, so the press that closes one reaches the header too.
    test('that closes a menu puts no reference into the formula being composed, and keeps the focus', () => {
        const ctx = composingFormula();
        expect(press(axis, ctx, { pressClosedMenu: true })).toBe(true);
        expect(ctx.picker.picked).toBeUndefined();
    });

    test('with no menu open still takes the reference', () => {
        const ctx = composingFormula();
        press(axis, ctx);
        expect(ctx.picker.picked).toMatchObject(
            axis === 'row' ? { row: [1, 1], column: [0, 4] } : { row: [0, 4], column: [1, 1] },
        );
    });

    // The pointer is at x 100 and y 30: column B and row 2.
    const reference = axis === 'row' ? '2:2' : 'B:B';

    test('picks the first range of a formula that has none yet', () => {
        const ctx = composingFormula();
        press(axis, ctx);
        expect(ctx.picker.selectingRangeIndex).toBe(0);
        // The drag that follows moves along the header's axis, and the picked range spans every line across.
        expect([ctx.picker.started, ctx.picker.dragRow, ctx.picker.dragColumn]).toEqual([
            false,
            axis === 'row',
            axis === 'column',
        ]);
        const picked = ctx.picker.picked;
        const [span, edges] =
            axis === 'row' ? [picked?.width_move, ctx.visibledatacolumn] : [picked?.height_move, ctx.visibledatarow];
        expect(span).toBe((edges.at(-1) ?? 0) - 1);
    });

    test('puts every line a merge on the pressed line reaches into the reference', () => {
        const config = { merge: { '1_1': { r: 1, c: 1, rs: 2, cs: 2 } } };
        const ctx = workbookContextFactory({ config });
        ctx.editingCellPosition = [0, 0];
        ctx.picker.started = true;
        press(axis, ctx);
        expect(ctx.picker.picked?.[axis]).toEqual([1, 2]);
    });

    test('with Ctrl starts the next range, with a comma only after a reference', () => {
        const ctx = composingFormula();
        const cellInput = document.createElement('div');
        cellInput.innerHTML = '<span>=SUM(</span>';
        window.getSelection()?.removeAllRanges();
        press(axis, ctx, { cellInput, ctrlKey: true });
        expect(cellInput.innerText).toBe(`=SUM(${reference}`);

        const closed = document.createElement('div');
        closed.innerHTML = '<span>=SUM(A1)</span>';
        window.getSelection()?.removeAllRanges();
        press(axis, composingFormula(), { cellInput: closed, ctrlKey: true });
        expect(closed.innerText).toBe(`=SUM(A1,${reference}`);
    });
});

test.each(['columns', 'rows'] as const)('a press on a %s edge resizes only while no formula picks a range', (axis) => {
    const edge = (ctx: Context) => {
        const area = document.createElement('div');
        handleSizeHandleMouseDown(ctx, new MouseEvent('mousedown', { clientX: 100, clientY: 30 }), axis, area, area);
        return [ctx.colsResizing, ctx.rowsResizing];
    };
    const resizing = axis === 'columns' ? [true, false] : [false, true];
    expect(edge(composingFormula())).toEqual([false, false]);
    expect(edge(workbookContextFactory())).toEqual(resizing);
});

describe.each(['column', 'row'] as const)('a press on a %s header while a cell is edited', (axis) => {
    // D4 is open with "typed" in its editor; the pointer is on column B or row 2.
    function editing() {
        const ctx = workbookContextFactory();
        ctx.editingCellPosition = [3, 3];
        const cellInput = document.createElement('div');
        cellInput.innerText = 'typed';
        ctx.getRefs().cellInput.current = cellInput;
        const applied: Op[][] = [];
        return { ctx, cellInput, applied, apply: (ops: Op[]) => applied.push(ops) > 0 };
    }

    test('types the edit into its cell, ends it and selects the line', () => {
        const { ctx, cellInput, applied, apply } = editing();
        press(axis, ctx, { cellInput, apply });
        expect(applied).toEqual([[{ kind: 'input', sheet: ctx.currentSheetId, cells: [[3, 3, { v: 'typed' }]] }]]);
        expect(ctx.editingCellPosition).toEqual([]);
        expect(ctx.selections?.at(-1)?.[axis]).toEqual([1, 1]);
    });

    test('keeps a refused edit open and selects nothing', () => {
        const { ctx, cellInput, applied, apply } = editing();
        ctx.allowEdit = false;
        const before = ctx.selections;
        press(axis, ctx, { cellInput, apply });
        expect(applied).toEqual([]);
        expect(ctx.editingCellPosition).toEqual([3, 3]);
        expect(ctx.selections).toBe(before);
    });
});

// A rendered context is a version the grid may still read, so Shift writes a new selection.
test.each(['column', 'row'] as const)('a Shift press on a %s header grows a new selection', (axis) => {
    const ctx = workbookContextFactory();
    ctx.selections = normalizeSelection(ctx, [{ row: [0, 0], column: [0, 0] }]);
    const before = ctx.selections?.[0];
    const copy = { ...before };
    press(axis, ctx, { shiftKey: true });
    expect(before).toEqual(copy);
    expect(ctx.selections?.at(-1)).not.toBe(before);
});

// The tests below name a cell by its line along the pressed axis and its line across it.
describe.each([
    { axis: 'row', other: 'column', size: 20, wide: 5 * 74 },
    { axis: 'column', other: 'row', size: 74, wide: 5 * 20 },
] as const)('whole lines from a $axis header', ({ axis, other, size, wide }) => {
    const cell = (along: number, across: number) =>
        axis === 'row' ? { row: along, column: across } : { row: across, column: along };
    const whole = (first: number, last: number): Rect =>
        axis === 'row' ? [first, 0, last, GRID_COLUMNS - 1] : [0, first, GRID_ROWS - 1, last];
    // The grid with one merge over two lines of the axis, and one cell selected.
    const selected = (along: number, across: number, merged?: { along: number; across: number }) => {
        const { row: r, column: c } = cell(merged?.along ?? 0, merged?.across ?? 0);
        const merge = { [`${r}_${c}`]: { r, c, rs: axis === 'row' ? 2 : 1, cs: axis === 'row' ? 1 : 2 } };
        const ctx = workbookContextFactory(merged && { config: { merge } });
        const { row, column } = cell(along, across);
        ctx.selections = [cellSelection(ctx, row, column)];
        return ctx;
    };

    test.each([
        { from: 'a cell in the first line across', focus: [3, 0], line: 1, lines: [1, 3] },
        { from: 'a cell further across', focus: [1, 2], line: 3, lines: [1, 3] },
        { from: 'the cell on the pressed line', focus: [2, 1], line: 2, lines: [2, 2] },
        {
            from: 'a merged cell, up to its first line',
            focus: [2, 0],
            merged: { along: 2, across: 0 },
            line: 1,
            lines: [1, 2],
        },
        { from: 'a cell, into a merge', focus: [0, 0], merged: { along: 1, across: 3 }, line: 1, lines: [0, 1] },
    ])('Shift takes them from $from', ({ focus: [along, across], merged, line, lines: [first, last] }) => {
        const ctx = selected(along, across, merged);
        press(axis, ctx, { line, shiftKey: true });
        expect(selectedRanges(ctx)).toEqual([whole(first, last)]);
        expect(activeCell(ctx.selections)).toEqual(cell(along, across));
        const [start, span, side, breadth] =
            axis === 'row'
                ? (['top_move', 'height_move', 'left_move', 'width_move'] as const)
                : (['left_move', 'width_move', 'top_move', 'height_move'] as const);
        const box = { [start]: first * size, [span]: (last - first + 1) * size - 1, [side]: 0, [breadth]: wide - 1 };
        expect(ctx.selections).toMatchObject([box]);
    });

    // Up to line 4, the last one, they cover every cell of the line before.
    test.each([1, 4])('Shift takes them to line %i after a line of the other axis, which it lets go', (line) => {
        const ctx = workbookContextFactory();
        press(other, ctx, { line: 1 });
        press(axis, ctx, { line, shiftKey: true });
        expect(selectedRanges(ctx)).toEqual([whole(0, line)]);
        expect(activeCell(ctx.selections)).toEqual(cell(0, 1));
    });

    test('a drag after a Shift press goes on from the active cell, both ways', () => {
        const ctx = selected(2, 1);
        press(axis, ctx, { line: 3, shiftKey: true });
        for (const [line, first, last] of [
            [4, 2, 4],
            [0, 0, 2],
        ]) {
            dragTo(axis, ctx, line);
            expect(selectedRanges(ctx)).toEqual([whole(first, last)]);
            expect(ctx.selections).toMatchObject([{ [other]: [0, 4] }]);
            expect(activeCell(ctx.selections)).toEqual(cell(2, 1));
        }
    });

    test('a drag after a Ctrl press grows the line it added, both ways', () => {
        const ctx = workbookContextFactory();
        press(axis, ctx, { line: 0 });
        ctx.selectionActive = false;
        press(axis, ctx, { line: 2, ctrlKey: true });
        dragTo(axis, ctx, 4);
        expect(selectedRanges(ctx)).toEqual([whole(0, 0), whole(2, 4)]);
        dragTo(axis, ctx, 1);
        expect(selectedRanges(ctx)).toEqual([whole(0, 0), whole(1, 2)]);
        expect(activeCell(ctx.selections)).toEqual(cell(2, 0));
    });

    // A delete would otherwise take lines the person never pressed.
    test('a drag, or a move on the pressed line, takes in no line of a merge it meets', () => {
        const ctx = selected(0, 0, { along: 2, across: 0 });
        press(axis, ctx, { line: 2 });
        const pressed = ctx.selections;
        dragTo(axis, ctx, 2);
        expect(ctx.selections).toBe(pressed);
        expect(selectedRanges(ctx)).toEqual([whole(2, 2)]);
        dragTo(axis, ctx, 1);
        expect(selectedRanges(ctx)).toEqual([whole(1, 2)]);
    });
});

describe.each([
    { axis: 'row', focus: 'row_focus', start: 'top_move', size: 'height_move', line: 20 },
    { axis: 'column', focus: 'column_focus', start: 'left_move', size: 'width_move', line: 74 },
] as const)('Shift presses on the $axis headers keep the first line pressed', ({ axis, focus, start, size, line }) => {
    test('back on it, as the whole selection', () => {
        const ctx = workbookContextFactory();
        press(axis, ctx, { line: 3 });
        press(axis, ctx, { line: 1, shiftKey: true });
        const box = { [start]: line, [size]: 3 * line - 1 };
        expect(ctx.selections).toMatchObject([{ [axis]: [1, 3], [focus]: 3, ...box }]);
        press(axis, ctx, { line: 3, shiftKey: true });
        const lineBox = { [start]: 3 * line, [size]: line - 1 };
        expect(ctx.selections).toMatchObject([{ [axis]: [3, 3], [focus]: 3, ...lineBox }]);
    });

    test('once it is hidden, up to the line shown in its place', () => {
        const ctx = workbookContextFactory();
        press(axis, ctx, { line: 3 });
        const edges = [line, 2 * line, 3 * line, 3 * line, 4 * line];
        if (axis === 'row') ctx.visibledatarow = edges;
        else ctx.visibledatacolumn = edges;
        ctx.selections = normalizeSelection(ctx, ctx.selections);
        press(axis, ctx, { line: 3, shiftKey: true });
        const box = { [start]: 3 * line, [size]: line - 1 };
        expect(ctx.selections).toMatchObject([{ [axis]: [3, 4], [focus]: 3, ...box }]);
    });
});
