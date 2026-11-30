// A read-only grid takes the keys that move and copy, and nothing that would write or open an editor: Enter and
// Shift+Enter move on as Tab does, every opener of the in-cell editor is refused, a typed key lands nowhere, and a cut
// is a copy. The same keys on a grid that edits open the editor and mark a move.

import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { handleGlobalKeyDown } = await import('../../../state/events/keyboard');
const { handleCut } = await import('../../../state/events/copy');
const { openCellEditor } = await import('../../../state/modules/cell-editor');
const { consumePendingCopy } = await import('../../../state/modules/clipboard');
const { workbookOf } = await import('../../book');
const { bookContext } = await import('../factories/book-context');
type Context = import('../../../state/context').Context;

function grid(allowEdit: boolean) {
    const input = document.createElement('div');
    document.body.append(input);
    const ctx = bookContext(workbookOf({ cells: { B2: 'keep', B3: 7 } }), {
        allowEdit,
        sheetFocused: true,
        selections: [{ row: [1, 1], column: [1, 1], row_focus: 1, column_focus: 1 }],
    });
    ctx.getRefs().cellInput.current = input;
    return { ctx, input };
}

// The key as the hidden cell input receives it, and whether the browser's own action was stopped.
function press(ctx: Context, input: HTMLDivElement, key: string, init: KeyboardEventInit = {}) {
    const e = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...init });
    Object.defineProperty(e, 'target', { value: input });
    handleGlobalKeyDown(ctx, () => {}, input, e);
    return e.defaultPrevented;
}

const focus = (ctx: Context) => [ctx.selections?.at(-1)?.row_focus, ctx.selections?.at(-1)?.column_focus];

describe('a read-only grid', () => {
    test('Enter moves the cell down and Shift+Enter up, as Tab moves it right, and opens nothing', () => {
        const { ctx, input } = grid(false);
        expect(press(ctx, input, 'Enter', { keyCode: 13 })).toBe(true);
        expect(focus(ctx)).toEqual([2, 1]);
        expect(press(ctx, input, 'Enter', { keyCode: 13, shiftKey: true })).toBe(true);
        expect(press(ctx, input, 'Enter', { keyCode: 13, shiftKey: true })).toBe(true);
        expect(focus(ctx)).toEqual([0, 1]);
        expect(ctx.editingCellPosition).toEqual([]);
    });

    test('a typed letter, F2 and Ctrl+Shift+; open no editor, and the letter lands nowhere', () => {
        const { ctx, input } = grid(false);
        expect(press(ctx, input, 'x', { keyCode: 88 })).toBe(true);
        press(ctx, input, 'F2', { keyCode: 113 });
        press(ctx, input, ':', { keyCode: 186, ctrlKey: true, metaKey: true, shiftKey: true });
        expect(ctx.editingCellPosition).toEqual([]);
        expect(input.innerHTML).toBe('');
    });

    test('every opener of the in-cell editor is refused', () => {
        const { ctx, input } = grid(false);
        openCellEditor(ctx, 1, 1, { caret: 'end' });
        openCellEditor(ctx, 1, 1, { html: '=SUM(' });
        expect(ctx.editingCellPosition).toEqual([]);
        expect(input.innerHTML).toBe('');
    });

    test('a cut puts the cells on the clipboard as a copy, so no box promises a move', () => {
        const { ctx } = grid(false);
        handleCut(ctx);
        expect(ctx.copyState?.cut).toBe(false);
        expect(consumePendingCopy()?.plainText).toBe('keep');
    });
});

describe('a grid that edits', () => {
    test('Enter opens the cell, and a typed letter opens it empty for the letter to land in', () => {
        const entered = grid(true);
        press(entered.ctx, entered.input, 'Enter', { keyCode: 13 });
        expect(entered.ctx.editingCellPosition).toEqual([1, 1]);
        expect(entered.input.textContent).toBe('keep');

        const typed = grid(true);
        expect(press(typed.ctx, typed.input, 'x', { keyCode: 88 })).toBe(false);
        expect(typed.ctx.editingCellPosition).toEqual([1, 1]);
    });

    test('a cut marks a move', () => {
        const { ctx } = grid(true);
        handleCut(ctx);
        expect(ctx.copyState?.cut).toBe(true);
        consumePendingCopy();
    });
});
