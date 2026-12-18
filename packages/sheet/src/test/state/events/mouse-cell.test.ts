// A mousedown on a cell carrying a data-validation affordance, driven through
// handleCellAreaMouseDown itself — the gate under test lives at the callsite, not
// in the predicates the sibling data-validation.test.ts covers.
//
// While a cell edit is open the click belongs to the edit: clicking a tick box to
// put its reference into an `=IF(` being composed used to ALSO toggle the box,
// writing the cell and kicking a recalc behind the half-typed formula. The
// handler needs a real DOM (getBoundingClientRect, window.getSelection, the
// contenteditable the formula is composed in), so this file installs happy-dom at
// module scope the way events/paste-html.test.ts does.

import { describe, expect, test } from 'bun:test';
import type { Op } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { cellGlyphAtPointer, handleCellAreaMouseDown } from '../../../state/events/mouse-cell';
import { cellTextBox, checkboxRect } from '../../../state/modules/cell-glyph';
import { normalizeSelection, selectedRanges } from '../../../state/modules/selection';
import type { DataValidationRule, GlobalCache } from '../../../state/types';
import type { SheetsContext } from '../factories/context';
import { contextFactory, loaded, workbookContextFactory } from '../factories/context';
import { validationsByCell } from '../factories/validations';

const win = installHappyDom();

const TICK_BOX: DataValidationRule = { type: 'checkbox', type2: '', value1: 'TRUE', value2: 'FALSE' };

// A2 carries a tick box holding FALSE; A1 is the cell a formula is composed in.
function tickBoxContext(): SheetsContext {
    const ctx = contextFactory() as SheetsContext;
    ctx.sheets[0].data = [
        [null, null, null, null],
        [{ v: false, m: 'FALSE', ct: { fa: 'General', t: 'b' } }, null, null, null],
        [null, null, null, null],
        [null, null, null, null],
    ];
    ctx.sheets[0].dataValidations = validationsByCell({ '1_0': TICK_BOX });
    ctx.editingCellPosition = [];
    return loaded(ctx);
}

// A2's painted tick box in sheet pixels, where a press is measured. A2 spans x 0..74, y 20..40, and the painter's
// text box for it lies a pixel right of those edges and reaches a pixel lower. An unaligned box is centered.
const PAINTED_BOX = checkboxRect(cellTextBox(1, 20, 75, 41), {});

function quietCache(state: Partial<GlobalCache> = {}): GlobalCache {
    return {
        scrollLeft: 0,
        scrollTop: 0,
        scrollListeners: new Set(),
        linkCardHeld: { current: false },
        ...state,
    };
}

// Returns whether the handler kept the browser from acting on the press, such as moving the focus out of the editor.
function mouseDownAt(
    ctx: SheetsContext,
    x: number,
    y: number,
    cacheState: Partial<GlobalCache> = {},
    apply: (ops: Op[]) => boolean = () => true,
    shiftKey = false,
): boolean {
    const globalCache = quietCache(cacheState);
    const container = win.document.createElement('div') as unknown as HTMLDivElement;
    container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
    const cellInput = win.document.createElement('div') as unknown as HTMLDivElement;
    let prevented = false;
    const preventDefault = () => {
        prevented = true;
    };
    const event = { button: 0, clientX: x, clientY: y, shiftKey, preventDefault } as unknown as MouseEvent;
    handleCellAreaMouseDown(ctx, apply, globalCache, event, cellInput, container);
    return prevented;
}

function mouseDownOnTickBox(ctx: SheetsContext) {
    mouseDownAt(ctx, PAINTED_BOX.x + PAINTED_BOX.size / 2, PAINTED_BOX.y + PAINTED_BOX.size / 2);
}

describe('handleCellAreaMouseDown — tick box', () => {
    test("ticks the box on a click on the painted box's last pixel, not one a pixel past it or above it", () => {
        const batches: Op[][] = [];
        const record = (ops: Op[]) => batches.push(ops) > 0;
        mouseDownAt(
            tickBoxContext(),
            PAINTED_BOX.x + PAINTED_BOX.size - 1,
            PAINTED_BOX.y + PAINTED_BOX.size - 1,
            {},
            record,
        );
        expect(batches).toEqual([[{ kind: 'input', sheet: 'id_1', cells: [[1, 0, { v: true }]] }]]);

        for (const [x, y] of [
            [PAINTED_BOX.x + PAINTED_BOX.size, PAINTED_BOX.y],
            [PAINTED_BOX.x, PAINTED_BOX.y - 1],
        ]) {
            mouseDownAt(tickBoxContext(), x, y, {}, record);
        }
        expect(batches).toHaveLength(1);
    });

    test('leaves the box alone while a formula is being composed, and still takes the reference', () => {
        const ctx = tickBoxContext();
        ctx.editingCellPosition = [0, 0];
        ctx.picker.started = true;
        ctx.formulaRangeHighlight = [];

        mouseDownOnTickBox(ctx);

        expect(ctx.sheets[0].data![1][0]).toEqual({ v: false, m: 'FALSE', ct: { fa: 'General', t: 'b' } });
        // The click did its editing job: A2 is the range the formula picked up.
        expect(ctx.picker.picked?.row).toEqual([1, 1]);
        expect(ctx.picker.picked?.column).toEqual([0, 0]);
    });
});

// A click on another cell ends an open edit as Enter does, as in Excel: D4 is open with "typed", and the click is on B2.
describe('handleCellAreaMouseDown — a click while a cell is edited', () => {
    function editing() {
        const ctx = workbookContextFactory();
        ctx.editingCellPosition = [3, 3];
        const input = win.document.createElement('div');
        input.textContent = 'typed';
        Object.assign(ctx.getRefs().cellInput, { current: input });
        const applied: Op[][] = [];
        return { ctx, applied, apply: (ops: Op[]) => applied.push(ops) > 0 };
    }

    test('types the edit into its cell, ends it and selects the cell clicked', () => {
        const { ctx, applied, apply } = editing();
        mouseDownAt(ctx, 100, 30, {}, apply);
        expect(applied).toEqual([[{ kind: 'input', sheet: ctx.currentSheetId, cells: [[3, 3, { v: 'typed' }]] }]]);
        expect(ctx.editingCellPosition).toEqual([]);
        expect(ctx.selections).toMatchObject([{ row: [1, 1], column: [1, 1] }]);
    });

    test('keeps a refused edit open and selects nothing', () => {
        const { ctx, applied, apply } = editing();
        ctx.allowEdit = false;
        const before = ctx.selections;
        mouseDownAt(ctx, 100, 30, {}, apply);
        expect(applied).toEqual([]);
        expect(ctx.editingCellPosition).toEqual([3, 3]);
        expect(ctx.selections).toBe(before);
    });
});

// A Ctrl-click while composing adds another reference, after a comma unless the formula already ends in one, an `=`
// or an opening bracket.
test('a Shift press on a cell after a column header selects up to the cell, not whole columns', () => {
    const ctx = workbookContextFactory();
    const lastRow = ctx.visibledatarow.length - 1;
    ctx.selections = normalizeSelection(ctx, [{ row: [0, lastRow], column: [0, 0], column_select: true }]);
    mouseDownAt(ctx, 100, 30, {}, () => true, true);
    expect(selectedRanges(ctx)).toEqual([[0, 0, 1, 1]]);
});

describe('handleCellAreaMouseDown — a Ctrl-click while composing a formula', () => {
    function ctrlClickA2(text: string): string {
        const ctx = tickBoxContext();
        ctx.editingCellPosition = [0, 0];
        ctx.picker.started = true;
        ctx.formulaRangeHighlight = [];
        const container = win.document.createElement('div') as unknown as HTMLDivElement;
        container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
        const cellInput = win.document.createElement('div') as unknown as HTMLDivElement;
        cellInput.innerText = text;
        // The caret an earlier test left in its own editor would take this reference.
        win.getSelection()?.removeAllRanges();
        const event = {
            button: 0,
            clientX: 30,
            clientY: 30,
            ctrlKey: true,
            preventDefault: () => {},
        } as unknown as MouseEvent;
        handleCellAreaMouseDown(ctx, () => true, quietCache(), event, cellInput, container);
        return cellInput.innerText;
    }

    test('adds no comma after an opening bracket', () => {
        expect(ctrlClickA2('=SUM(')).toBe('=SUM(A2');
    });

    test('adds a comma after a reference', () => {
        expect(ctrlClickA2('=SUM(A1')).toStartWith('=SUM(A1,');
    });
});

// The menu bar's menus leave the page live, so the press that closes one reaches the grid too.
describe('handleCellAreaMouseDown — a press that closes a menu', () => {
    // The browser would move the focus out of the editor, and its caret to the start, as a reference press never does.
    test('puts no reference into the formula being composed, and leaves the caret where it was', () => {
        const ctx = tickBoxContext();
        ctx.editingCellPosition = [0, 0];
        ctx.picker.started = true;
        ctx.formulaRangeHighlight = [];
        expect(mouseDownAt(ctx, 30, 30, { pressClosedMenu: true })).toBe(true);
        expect(ctx.picker.picked).toBeUndefined();

        mouseDownAt(ctx, 30, 30, { pressClosedMenu: false });
        expect(ctx.picker.picked?.row).toEqual([1, 1]);
    });

    test('still moves the selection when no formula waits for a reference', () => {
        const ctx = tickBoxContext();
        mouseDownAt(ctx, 30, 30, { pressClosedMenu: true });
        expect(ctx.selections?.[0]?.row).toEqual([1, 1]);
    });
});

// A press on a list chevron or a tick box outranks the selection box's DOM drag targets. OverlayVisuals asks
// cellGlyphAtPointer before either handle starts its drag, and lets a glyph press bubble to the cell area. These pin
// that the predicate answers at the overlapping points and that the cell-area mousedown then does the glyph's job. A1
// is selected, so its bottom-right 8px are the fill handle's grab and the 2px inside every edge the move band's.
describe('cell glyphs over the selection drag handles', () => {
    const LIST_RULE: DataValidationRule = { type: 'dropdown', type2: '', value1: 'Red,Green,Blue', value2: '' };

    function selectedA1(): SheetsContext {
        const ctx = contextFactory() as SheetsContext;
        ctx.editingCellPosition = [];
        ctx.selections = [
            {
                row: [0, 0],
                column: [0, 0],
                row_focus: 0,
                column_focus: 0,
                left: 0,
                width: 73,
                top: 0,
                height: 19,
                left_move: 0,
                width_move: 73,
                top_move: 0,
                height_move: 19,
            },
        ];
        return ctx;
    }

    function glyphAt(ctx: SheetsContext, x: number, y: number) {
        const scrollEl = win.document.createElement('div') as unknown as HTMLDivElement;
        scrollEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
        const event = { clientX: x, clientY: y } as MouseEvent;
        return cellGlyphAtPointer(ctx, event, scrollEl);
    }

    test('the list chevron at the fill corner opens the list, no fill drag', () => {
        const ctx = selectedA1();
        ctx.sheets[0].dataValidations = validationsByCell({ '0_0': LIST_RULE });
        loaded(ctx);
        // Inside the 8px glyph (x 62..70, y 6..14) and inside the fill grab.
        expect(glyphAt(ctx, 68, 13)).toBe('dropdown');
        mouseDownAt(ctx, 68, 13);
        expect(ctx.validationListOpen).toBe(true);
        expect(ctx.cellSelectExtending).toBeFalsy();
        expect(ctx.cellSelectMoving).toBeFalsy();
    });

    test('a corner mark under the move band is no glyph, so the band keeps its press', () => {
        const ctx = selectedA1();
        ctx.sheets[0].data![0][0] = { v: 1, m: '1', commentCardIds: ['card'] };
        ctx.sheets[0].dataValidations = validationsByCell({
            '0_0': { type: 'number', type2: 'moreThanThe', value1: '3', value2: '' },
        });
        loaded(ctx);
        expect(glyphAt(ctx, 72, 1)).toBeUndefined();
        expect(glyphAt(ctx, 1, 5)).toBeUndefined();
    });

    test('outside the cell area nothing answers', () => {
        const ctx = selectedA1();
        ctx.sheets[0].dataValidations = validationsByCell({ '0_0': LIST_RULE });
        loaded(ctx);
        expect(glyphAt(ctx, -1, 13)).toBeUndefined();
    });
});
