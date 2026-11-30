// A mousedown on a column or row header, driven through the handlers themselves. The menu bar's menus leave the page
// live, so the press that closes one reaches a header too; while a formula waits for a reference it must not put
// `B:B` into it.

import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { Context } from '../../../state/context';
import { handleColumnHeaderMouseDown, handleRowHeaderMouseDown } from '../../../state/events/mouse-header';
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
    handler: typeof handleColumnHeaderMouseDown | typeof handleRowHeaderMouseDown,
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
    handler(ctx, globalCache, event, container, cellInput, null);
    return prevented;
}

describe.each([
    ['column', handleColumnHeaderMouseDown],
    ['row', handleRowHeaderMouseDown],
])('a press on a %s header', (name, handler) => {
    test('that closes a menu puts no reference into the formula being composed, and keeps the focus', () => {
        const ctx = composingFormula();
        expect(press(handler, ctx, true)).toBe(true);
        expect(ctx.picker.func_selectedrange).toBeUndefined();
    });

    test('with no menu open still takes the reference', () => {
        const ctx = composingFormula();
        press(handler, ctx, false);
        expect(ctx.picker.func_selectedrange).toBeDefined();
    });

    // The pointer is at x 100 and y 30: column B and row 2.
    const reference = name === 'row' ? '2:2' : 'B:B';

    test('picks the first range of a formula that has none yet', () => {
        const ctx = composingFormula();
        press(handler, ctx, false);
        expect(ctx.picker.selectingRangeIndex).toBe(0);
    });

    test('with Ctrl starts the next range, with a comma only after a reference', () => {
        const ctx = composingFormula();
        const cellInput = document.createElement('div');
        cellInput.innerHTML = '<span>=SUM(</span>';
        window.getSelection()?.removeAllRanges();
        press(handler, ctx, false, cellInput, true);
        expect(cellInput.innerText).toBe(`=SUM(${reference}`);

        const closed = document.createElement('div');
        closed.innerHTML = '<span>=SUM(A1)</span>';
        window.getSelection()?.removeAllRanges();
        press(handler, composingFormula(), false, closed, true);
        expect(closed.innerText).toBe(`=SUM(A1,${reference}`);
    });
});
