// A mousedown on a column or row header, driven through the handlers themselves. The menu bar's menus leave the page
// live, so the press that closes one reaches a header too; while a formula waits for a reference it must not put
// `B:B` into it, and a press on a header's edge then resizes nothing.

import { describe, expect, test } from 'bun:test';
import type { Op } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { Context } from '../../../state/context';
import { handleHeaderMouseDown } from '../../../state/events/mouse-header';
import { handleSizeHandleMouseDown } from '../../../state/events/mouse-resize';
import { normalizeSelection, selectedRanges } from '../../../state/modules/selection';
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
    pressClosedMenu?: boolean;
    cellInput?: HTMLDivElement;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    apply?: (ops: Op[]) => boolean;
};

function press(axis: 'row' | 'column', ctx: Context, options: Press = {}) {
    const { pressClosedMenu = false, cellInput = document.createElement('div'), apply = () => true } = options;
    const globalCache: GlobalCache = {
        scrollLeft: 0,
        scrollTop: 0,
        scrollListeners: new Set(),
        linkCardHeld: { current: false },
        pressClosedMenu,
    };
    const container = document.createElement('div');
    container.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    let prevented = false;
    const { ctrlKey = false, shiftKey = false } = options;
    const event = new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 30, ctrlKey, shiftKey });
    event.preventDefault = () => {
        prevented = true;
    };
    handleHeaderMouseDown(ctx, apply, globalCache, event, container, cellInput, null, axis);
    return prevented;
}

describe.each(['column', 'row'] as const)('a press on a %s header', (axis) => {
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

test.each(['column', 'row'] as const)('a Shift press on a %s header keeps whole lines whole along it', (axis) => {
    const ctx = workbookContextFactory();
    press(axis, ctx);
    const [picked] = selectedRanges(ctx);
    press(axis, ctx, { shiftKey: true });
    expect(selectedRanges(ctx)).toEqual([picked]);
    // Across it, the press leaves a part of each line.
    press(axis === 'column' ? 'row' : 'column', ctx, { shiftKey: true });
    expect(selectedRanges(ctx)).toEqual([axis === 'column' ? [0, 1, 1, 1] : [1, 0, 1, 1]]);
});
