// A mousedown on a column or row header, driven through the handlers themselves. The menu bar's menus leave the page
// live, so the press that closes one reaches a header too; while a formula waits for a reference it must not put
// `B:B` into it.

import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { Context } from '../../../state/context';
import { handleHeaderMouseDown } from '../../../state/events/mouse-header';
import type { GlobalCache } from '../../../state/types';
import { workbookContextFactory } from '../factories/context';
import { stubMeasuringCanvas } from '../factories/measuring-canvas';

stubMeasuringCanvas(installHappyDom());

function composingFormula(): Context {
    const ctx = workbookContextFactory();
    ctx.editingCellPosition = [0, 0];
    ctx.picker.rangestart = true;
    ctx.formulaRangeHighlight = [];
    return ctx;
}

function press(
    axis: 'row' | 'column',
    ctx: Context,
    pressClosedMenu: boolean,
    cellInput = document.createElement('div'),
    ctrlKey = false,
) {
    const globalCache: GlobalCache = {
        scrollLeft: 0,
        scrollTop: 0,
        scrollListeners: new Set(),
        pressClosedMenu,
    };
    const container = document.createElement('div');
    container.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    let prevented = false;
    const event = new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 30, ctrlKey });
    event.preventDefault = () => {
        prevented = true;
    };
    handleHeaderMouseDown(ctx, () => {}, globalCache, event, container, cellInput, null, axis);
    return prevented;
}

describe.each(['column', 'row'] as const)('a press on a %s header', (axis) => {
    test('that closes a menu puts no reference into the formula being composed, and keeps the focus', () => {
        const ctx = composingFormula();
        expect(press(axis, ctx, true)).toBe(true);
        expect(ctx.picker.func_selectedrange).toBeUndefined();
    });

    test('with no menu open still takes the reference', () => {
        const ctx = composingFormula();
        press(axis, ctx, false);
        expect(ctx.picker.func_selectedrange).toBeDefined();
    });

    // The pointer is at x 100 and y 30: column B and row 2.
    const reference = axis === 'row' ? '2:2' : 'B:B';

    test('picks the first range of a formula that has none yet', () => {
        const ctx = composingFormula();
        press(axis, ctx, false);
        expect(ctx.picker.selectingRangeIndex).toBe(0);
        // The drag that follows moves along the header's axis, and the picked range spans every line across.
        expect([ctx.picker.rangestart, ctx.picker.rangedrag_row_start, ctx.picker.rangedrag_column_start]).toEqual([
            false,
            axis === 'row',
            axis === 'column',
        ]);
        const picked = ctx.picker.func_selectedrange;
        const [span, edges] =
            axis === 'row' ? [picked?.width_move, ctx.visibledatacolumn] : [picked?.height_move, ctx.visibledatarow];
        expect(span).toBe((edges.at(-1) ?? 0) - 1);
    });

    test('with Ctrl starts the next range, with a comma only after a reference', () => {
        const ctx = composingFormula();
        const cellInput = document.createElement('div');
        cellInput.innerHTML = '<span>=SUM(</span>';
        window.getSelection()?.removeAllRanges();
        press(axis, ctx, false, cellInput, true);
        expect(cellInput.innerText).toBe(`=SUM(${reference}`);

        const closed = document.createElement('div');
        closed.innerHTML = '<span>=SUM(A1)</span>';
        window.getSelection()?.removeAllRanges();
        press(axis, composingFormula(), false, closed, true);
        expect(closed.innerText).toBe(`=SUM(A1,${reference}`);
    });
});
