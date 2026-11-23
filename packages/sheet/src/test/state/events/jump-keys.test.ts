// Home, End, Page Up and Page Down move the selection as in Google Sheets: Home to the row's first column past the
// frozen ones, End to the grid's last column, ⌘ or Ctrl with them to the sheet's first or last cell, and the page keys
// one screen down or up with the view. Shift grows the range instead, as in Excel. Hidden lines are stepped over and a
// merge is taken whole, on a read-only grid as on one that edits, and none of them opens an editor.

import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { columnIndexToLabel } = await import('@workspace/lib/sheets');
const { handleGlobalKeyDown } = await import('../../../state/events/keyboard');
const { workbookOf } = await import('../../book');
const { bookContext } = await import('../factories/book-context');
type Context = import('../../../state/context').Context;
type SheetSpec = import('../../book').SheetSpec;

// The grid is 100 rows of 20 px and 26 columns; the screen holds ten rows under the column header.
function grid(spec: SheetSpec, at: [number, number], allowEdit = false) {
    const input = document.createElement('div');
    document.body.append(input);
    const ctx = bookContext(workbookOf({ cells: { C3: 'x', E3: 'y', H10: 'z' }, ...spec }), {
        allowEdit,
        sheetFocused: true,
        cellmainHeight: 200,
        cellmainWidth: 800,
        selections: [{ row: [at[0], at[0]], column: [at[1], at[1]], row_focus: at[0], column_focus: at[1] }],
    });
    ctx.getRefs().cellInput.current = input;
    return { ctx, input };
}

function press(ctx: Context, input: HTMLDivElement, key: string, init: KeyboardEventInit = {}) {
    const e = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...init });
    Object.defineProperty(e, 'target', { value: input });
    handleGlobalKeyDown(ctx, input, e);
    return e.defaultPrevented;
}

// The last range in A1 terms with its focus cell after it, such as `C3:Z3 C3`, or the one cell it is.
function selected(ctx: Context) {
    const last = ctx.selections?.at(-1);
    if (last?.row_focus == null || last.column_focus == null) return '';
    const a1 = (row: number, column: number) => `${columnIndexToLabel(column)}${row + 1}`;
    const from = a1(last.row[0], last.column[0]);
    const to = a1(last.row[1], last.column[1]);
    return from === to ? from : `${from}:${to} ${a1(last.row_focus, last.column_focus)}`;
}

describe('Home and End', () => {
    test('Home moves to the first column of the row and End to the last, on a read-only grid, opening nothing', () => {
        const { ctx, input } = grid({}, [2, 3]);
        expect(press(ctx, input, 'Home')).toBe(true);
        expect(selected(ctx)).toBe('A3');
        expect(press(ctx, input, 'End')).toBe(true);
        expect(selected(ctx)).toBe('Z3');
        expect(ctx.editingCellPosition).toEqual([]);
    });

    test('⌘ or Ctrl with Home goes to A1 and with End to the grid’s last cell', () => {
        const { ctx, input } = grid({}, [5, 5], true);
        press(ctx, input, 'End', { ctrlKey: true });
        expect(selected(ctx)).toBe('Z100');
        press(ctx, input, 'Home', { metaKey: true });
        expect(selected(ctx)).toBe('A1');
        expect(ctx.editingCellPosition).toEqual([]);
    });

    test('Home stops past the frozen columns, and ⌘+Home at the first cell past the frozen panes', () => {
        const { ctx, input } = grid({ fields: { frozenRows: 2, frozenColumns: 1 } }, [13, 0]);
        press(ctx, input, 'Home');
        expect(selected(ctx)).toBe('B14');
        press(ctx, input, 'Home', { metaKey: true });
        expect(selected(ctx)).toBe('B3');
    });

    test('a hidden first or last column, and hidden last rows, are stepped over', () => {
        const { ctx, input } = grid(
            {
                columns: [
                    [[0, 0], { hidden: 1 }],
                    [[24, 25], { hidden: 1 }],
                ],
                rows: [[[98, 99], { hidden: 1 }]],
            },
            [4, 4],
        );
        press(ctx, input, 'Home');
        expect(selected(ctx)).toBe('B5');
        press(ctx, input, 'End', { ctrlKey: true });
        expect(selected(ctx)).toBe('X98');
    });

    test('a merge at the end is selected whole, its first cell the focus', () => {
        const { ctx, input } = grid({ merges: ['A5:B6', 'Y5:Z6'] }, [5, 4]);
        press(ctx, input, 'Home');
        expect(selected(ctx)).toBe('A5:B6 A5');
        press(ctx, input, 'End');
        expect(selected(ctx)).toBe('Y5:Z6 Y5');
    });

    test('Shift grows the range from the focus to the row’s first or last column', () => {
        const { ctx, input } = grid({}, [2, 2]);
        press(ctx, input, 'End', { shiftKey: true });
        expect(selected(ctx)).toBe('C3:Z3 C3');
        press(ctx, input, 'Home', { shiftKey: true });
        expect(selected(ctx)).toBe('A3:C3 C3');
    });

    test('⌘ or Ctrl with Shift grows the range to the sheet’s first or last cell', () => {
        const { ctx, input } = grid({}, [1, 1]);
        press(ctx, input, 'End', { shiftKey: true, ctrlKey: true });
        expect(selected(ctx)).toBe('B2:Z100 B2');
        press(ctx, input, 'Home', { shiftKey: true, metaKey: true });
        expect(selected(ctx)).toBe('A1:B2 B2');
    });

    test('in an open cell the keys are the editor’s', () => {
        const { ctx, input } = grid({}, [2, 3], true);
        ctx.editingCellPosition = [2, 3];
        expect(press(ctx, input, 'Home')).toBe(false);
        expect(press(ctx, input, 'PageDown')).toBe(false);
        expect(selected(ctx)).toBe('D3');
    });
});

describe('Page Down and Page Up', () => {
    test('move the selection one screen and scroll the view with it', () => {
        const { ctx, input } = grid({}, [3, 2]);
        expect(press(ctx, input, 'PageDown')).toBe(true);
        expect(selected(ctx)).toBe('C14');
        expect(ctx.scrollRequest?.top).toBe(200);

        ctx.scrollTop = 200;
        expect(press(ctx, input, 'PageUp')).toBe(true);
        expect(selected(ctx)).toBe('C4');
        expect(ctx.scrollRequest?.top).toBe(0);
    });

    test('stop at the grid’s first and last row', () => {
        const { ctx, input } = grid({}, [95, 2]);
        press(ctx, input, 'PageDown');
        expect(selected(ctx)).toBe('C100');
        for (let i = 0; i < 10; i += 1) press(ctx, input, 'PageUp');
        expect(selected(ctx)).toBe('C1');
        expect(ctx.scrollRequest?.top).toBe(0);
    });

    test('a screen under frozen rows is the part that scrolls, and Page Up stops below them', () => {
        const { ctx, input } = grid({ fields: { frozenRows: 2 } }, [5, 1]);
        press(ctx, input, 'PageDown');
        expect(selected(ctx)).toBe('B14');
        press(ctx, input, 'PageUp');
        press(ctx, input, 'PageUp');
        expect(selected(ctx)).toBe('B3');
    });

    test('hidden rows take no room on the screen, and a merge is selected whole', () => {
        const { ctx, input } = grid({ rows: [[[5, 9], { hidden: 1 }]], merges: ['C18:C20'] }, [3, 2]);
        press(ctx, input, 'PageDown');
        expect(selected(ctx)).toBe('C18:C20 C18');
    });

    test('Shift grows the range by a screen from its moving end', () => {
        const { ctx, input } = grid({}, [3, 2]);
        press(ctx, input, 'PageDown', { shiftKey: true });
        expect(selected(ctx)).toBe('C4:C14 C4');
        press(ctx, input, 'PageDown', { shiftKey: true });
        expect(selected(ctx)).toBe('C4:C24 C4');
        press(ctx, input, 'PageUp', { shiftKey: true });
        expect(selected(ctx)).toBe('C4:C14 C4');
    });
});
